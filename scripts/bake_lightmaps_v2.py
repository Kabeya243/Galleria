#!/usr/bin/env python3
"""Ray-traced-class baked lightmaps v2 (Dec 2026).

Replaces the v1 gradient bake with a real offline lighting solve per
layout, in pure numpy (Blender/Cycles is not available on this VM):

  direct light   analytic ray sampling from the actual fixtures:
                 track spots along every wall (position, aim, cone
                 penumbra, inverse-square falloff, warm 3500 K tint)
                 and ceiling diffuser area lights (sampled grid),
                 plus neutral-warm skylight for the Sunlight hall.
  global bounce  patch radiosity over the whole room box (walls,
                 floor, ceiling): form factors between ~1 m patches,
                 coloured albedos, iterated to convergence. This is
                 the diffuse GI that makes corners fall off, floors
                 throw warm bounce up the walls and ceilings glow
                 softly instead of reading flat grey.

Per-texel irradiance = analytic direct + bilinear bounce field,
tone mapped into lightMap textures under public/lightmaps/v2/.
Public view = baked + realtime accent spots; editor stays realtime.
Regenerate: python3 scripts/bake_lightmaps_v2.py [layout ...]
"""
import math
import os
import re
import sys

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "lightmaps", "v2")
os.makedirs(OUT, exist_ok=True)

HERO = {"sunlight", "parquet", "blank", "classique", "musee", "halle", "loft"}
WARM_SPOT = np.array([1.0, 0.845, 0.62])
WARM_DIFF = np.array([1.0, 0.92, 0.80])
SKYLIGHT = np.array([0.96, 0.97, 1.0])


def layouts():
    src = open(os.path.join(ROOT, "lib", "rooms.ts")).read()
    result = {}
    for m in re.finditer(r'^  "?([a-z][a-z0-9-]*)"?: \{\n(.*?)^  \},', src, re.M | re.S):
        key, body = m.group(1), m.group(2)
        w = re.search(r"width: ([\d.]+)", body)
        d = re.search(r"depth: ([\d.]+)", body)
        h = re.search(r"height: ([\d.]+|SUNLIGHT_HEIGHT)", body)
        if w and d and h:
            height = 5.0 if h.group(1) == "SUNLIGHT_HEIGHT" else float(h.group(1))
            result[key] = (float(w.group(1)), float(d.group(1)), height)
    return result


def fixtures(W, D, H, key):
    """Spot + area light rig mirroring the in-scene fixtures."""
    spots = []  # pos, aim, color*intensity
    rail_y = min(H - 0.35, 4.6)
    for wall_len, fixed, axis, sign in [
        (W, -D / 2, "z", 1), (W, D / 2, "z", -1),
        (D, -W / 2, "x", 1), (D, W / 2, "x", -1),
    ]:
        n = max(2, round(wall_len / 3.4))
        for i in range(n):
            off = -wall_len / 2 + wall_len * (i + 0.5) / n
            if axis == "z":
                pos = np.array([off, rail_y, fixed + sign * 0.95])
                aim = np.array([off, 2.05, fixed])
            else:
                pos = np.array([fixed + sign * 0.95, rail_y, off])
                aim = np.array([fixed, 2.05, off])
            spots.append((pos, aim, WARM_SPOT * 12.0))
    areas = []  # sample points of ceiling diffusers, downward
    cols = max(1, round(W / 7)); rows = max(1, round(D / 7))
    cw, cd = W * 0.72 / cols, D * 0.72 / rows
    for i in range(cols):
        for j in range(rows):
            cx = -W / 2 + W * (i + 0.5) / cols
            cz = -D / 2 + D * (j + 0.5) / rows
            for a in (-0.32, 0, 0.32):
                for b in (-0.32, 0, 0.32):
                    areas.append((np.array([cx + a * cw, H - 0.05, cz + b * cd]),
                                  WARM_DIFF * (2.6 if key != "sunlight" else 1.5)))
    if key == "sunlight":  # skylight daylight, kept neutral-warm
        for i in range(7):
            cx = -W / 2 + W * (i + 0.5) / 7
            for b in (-0.25, 0.25):
                areas.append((np.array([cx, H - 0.05, b * D]), SKYLIGHT * 3.4))
    return spots, areas


def direct_irradiance(points, normals, spots, areas):
    """Analytic direct irradiance, batched over lights."""
    irr = np.zeros((len(points), 3))
    if spots:
        spos = np.array([s[0] for s in spots])
        saxis = np.array([(s[1] - s[0]) / np.linalg.norm(s[1] - s[0]) for s in spots])
        spow = np.array([s[2] for s in spots])
        for s in range(0, len(points), 65536):
            p = points[s:s + 65536]; n = normals[s:s + 65536]
            d = spos[None] - p[:, None]                      # (c, L, 3)
            r2 = np.einsum("ijk,ijk->ij", d, d) + 0.35
            d /= np.sqrt(r2)[..., None]
            cos_surf = np.clip(np.einsum("ik,ijk->ij", n, d), 0, None)
            cos_cone = -np.einsum("ijk,jk->ij", d, saxis)
            cone = np.clip((cos_cone - 0.42) / 0.48, 0, 1)
            cone = cone * cone * (3 - 2 * cone)
            irr[s:s + 65536] += (cos_surf * cone / r2) @ spow
    if areas:
        apos = np.array([a[0] for a in areas])
        apow = np.array([a[1] for a in areas])
        for s in range(0, len(points), 65536):
            p = points[s:s + 65536]; n = normals[s:s + 65536]
            d = apos[None] - p[:, None]
            r2 = np.einsum("ijk,ijk->ij", d, d) + 0.8
            d /= np.sqrt(r2)[..., None]
            cos_surf = np.clip(np.einsum("ik,ijk->ij", n, d), 0, None)
            irr[s:s + 65536] += (cos_surf / r2) @ apow
    return irr


class Surface:
    def __init__(self, name, origin, u, v, normal, albedo):
        self.name = name; self.origin = np.array(origin, float)
        self.u = np.array(u, float); self.v = np.array(v, float)
        self.normal = np.array(normal, float); self.albedo = np.array(albedo, float)
        self.lu = np.linalg.norm(self.u); self.lv = np.linalg.norm(self.v)

    def grid(self, nu, nv):
        """Texel centres, v=0 at top of texture."""
        us = (np.arange(nu) + 0.5) / nu
        vs = (np.arange(nv) + 0.5) / nv
        uu, vv = np.meshgrid(us, vs)
        pts = (self.origin + uu[..., None] * self.u + vv[..., None] * self.v)
        return pts.reshape(-1, 3)


def room_surfaces(W, D, H):
    wall_alb = [0.93, 0.90, 0.84]; floor_alb = [0.42, 0.30, 0.19]
    ceil_alb = [0.92, 0.89, 0.83]
    return [
        Surface("back", (-W/2, H, -D/2), (W, 0, 0), (0, -H, 0), (0, 0, 1), wall_alb),
        Surface("front", (W/2, H, D/2), (-W, 0, 0), (0, -H, 0), (0, 0, -1), wall_alb),
        Surface("left", (-W/2, H, D/2), (0, 0, -D), (0, -H, 0), (1, 0, 0), wall_alb),
        Surface("right", (W/2, H, -D/2), (0, 0, D), (0, -H, 0), (-1, 0, 0), wall_alb),
        Surface("floor", (-W/2, 0, -D/2), (W, 0, 0), (0, 0, D), (0, 1, 0), floor_alb),
        Surface("ceiling", (-W/2, H, D/2), (W, 0, 0), (0, 0, -D), (0, -1, 0), ceil_alb),
    ]


def radiosity(surfaces, spots, areas):
    """Patch GI. Returns per-surface bounce irradiance grids."""
    patch = 0.9
    pos, nrm, alb, area, owner = [], [], [], [], []
    grids = []
    for si, s in enumerate(surfaces):
        nu = max(2, round(s.lu / patch)); nv = max(2, round(s.lv / patch))
        grids.append((nu, nv))
        pts = s.grid(nu, nv)
        pos.append(pts); nrm.append(np.tile(s.normal, (len(pts), 1)))
        alb.append(np.tile(s.albedo, (len(pts), 1)))
        area.append(np.full(len(pts), s.lu * s.lv / (nu * nv)))
        owner.append(np.full(len(pts), si))
    pos = np.vstack(pos); nrm = np.vstack(nrm); alb = np.vstack(alb)
    area = np.concatenate(area); owner = np.concatenate(owner)
    direct = direct_irradiance(pos, nrm, spots, areas)
    # Form factors (convex box: facing test is the visibility test).
    F = np.zeros((len(pos), len(pos)), np.float32)
    for s in range(0, len(pos), 512):
        d = pos[None, :, :] - pos[s:s+512, None, :]
        r2 = np.einsum("ijk,ijk->ij", d, d)
        r = np.sqrt(np.maximum(r2, 1e-6))
        ci = np.einsum("ik,ijk->ij", nrm[s:s+512], d) / r
        cj = -np.einsum("jk,ijk->ij", nrm, d) / r
        F[s:s+512] = np.clip(ci, 0, None) * np.clip(cj, 0, None) * area[None, :] / (math.pi * np.maximum(r2, 0.05))
    np.fill_diagonal(F, 0)
    # Renormalise rows to <=0.98 (energy conservation in a closed box).
    rs = F.sum(1, keepdims=True)
    F *= np.minimum(1.0, 0.98 / np.maximum(rs, 1e-6))
    B = alb * direct
    bounce = np.zeros_like(B)
    for _ in range(24):
        bounce = F @ B
        B_new = alb * (direct + bounce)
        if np.abs(B_new - B).max() < 1e-4:
            B = B_new; break
        B = B_new
    bounce = F @ B
    out = []
    start = 0
    for si, (nu, nv) in enumerate(grids):
        n = nu * nv
        out.append(bounce[start:start+n].reshape(nv, nu, 3))
        start += n
    return out


def upsample(grid, nu, nv):
    img = Image.fromarray(np.clip(grid * 255, 0, 255).astype(np.uint8)) if False else None
    # Bilinear via PIL on float channels separately.
    chans = []
    for c in range(3):
        im = Image.fromarray(grid[..., c].astype(np.float32), mode="F")
        chans.append(np.asarray(im.resize((nu, nv), Image.BILINEAR), float))
    return np.stack(chans, -1)


def bake_surface(surface, bounce_grid, spots, areas, nu, nv, exposure):
    # Direct light is smooth: solve at most 2048 wide, upsample after.
    scale = 4 if nu > 2048 else (2 if nu > 1024 else 1)
    cu, cv = nu // scale, nv // scale
    pts = surface.grid(cu, cv)
    nrm = np.tile(surface.normal, (len(pts), 1))
    direct = direct_irradiance(pts, nrm, spots, areas).reshape(cv, cu, 3)
    total = direct + upsample(bounce_grid, cu, cv)
    # Auto-exposure: radiosity energy varies with room size, so anchor
    # the 88th percentile to a bright-but-not-clipped arch value and
    # let corners/skirting fall where physics puts them.
    lum = total.mean(-1, keepdims=True)
    total = lum + (total - lum) * 0.55
    lum = total.mean(-1)
    anchor = np.percentile(lum, 92) + 1e-6
    x = total * (exposure / anchor)
    y = x / (1 + 0.45 * x) * 1.45
    y = np.clip(y, 0, 1)
    if scale > 1:
        y = upsample(y, nu, nv)
    return np.clip(y, 0, 1)


def save(arr, path, quality=88):
    img = Image.fromarray((arr * 255).astype(np.uint8))
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    img.save(path, quality=quality)
    return os.path.getsize(path)


def bake_layout(key, W, D, H):
    spots, areas = fixtures(W, D, H, key)
    surfaces = room_surfaces(W, D, H)
    bounce = radiosity(surfaces, spots, areas)
    hero = key in HERO
    wall_nu, wall_nv = (4096, 2048) if key in ("sunlight", "parquet") else (2048, 1024)
    fc = 2048 if hero else 1024
    sizes = {}
    # Wall texture: bake the back wall (longest read), shared by all.
    arr = bake_surface(surfaces[0], bounce[0], spots, areas, wall_nu, wall_nv, 0.92)
    sizes["wall"] = save(arr, os.path.join(OUT, f"{key}-wall.jpg"))
    arr = bake_surface(surfaces[4], bounce[4], spots, areas, fc, fc, 0.78)
    sizes["floor"] = save(arr, os.path.join(OUT, f"{key}-floor.jpg"))
    arr = bake_surface(surfaces[5], bounce[5], spots, areas, fc, fc, 0.9)
    sizes["ceiling"] = save(arr, os.path.join(OUT, f"{key}-ceiling.jpg"))
    print(key, {k: f"{v//1024}KB" for k, v in sizes.items()}, flush=True)
    return sizes


def bake_partition():
    W, D, H = 6.0, 6.0, 3.2
    spots, areas = fixtures(W, D, H, "blank")
    surfaces = room_surfaces(W, D, H)
    bounce = radiosity(surfaces, spots, areas)
    arr = bake_surface(surfaces[0], bounce[0], spots, areas, 2048, 1024, 0.92)
    print("partition", save(arr, os.path.join(OUT, "partition.jpg")) // 1024, "KB")


if __name__ == "__main__":
    all_layouts = layouts()
    keys = sys.argv[1:] or sorted(all_layouts)
    for key in keys:
        bake_layout(key, *all_layouts[key])
    if not sys.argv[1:]:
        bake_partition()
