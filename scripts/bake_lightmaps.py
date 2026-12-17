#!/usr/bin/env python3
"""Bake architectural lightmaps per gallery layout (Level 2, Dec 2026).

Reproducible offline bake: reads layout dimensions from lib/rooms.ts
and writes warm baked lighting textures to public/lightmaps/v1/:
  <layout>-wall.jpg    soft ambient, spotlight arch scallops along the
                       hanging line, skirting contact shading, corner
                       falloff, ceiling glow at the top
  <layout>-floor.jpg   warm pools under the hanging walls, edge AO
  <layout>-ceiling.jpg diffuser glow grid on warm cream
  partition.jpg        shared freestanding-panel bake

The public exhibition view loads these as lightMap (channel 0, the
geometry uv), on top of a few realtime accent spots. The editor
stays realtime. Regenerate with: python3 scripts/bake_lightmaps.py
"""
import math
import os
import re

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "lightmaps", "v1")
os.makedirs(OUT, exist_ok=True)


def layouts():
    src = open(os.path.join(ROOT, "lib", "rooms.ts")).read()
    result = {}
    # Layout blocks: key at two-space indent, then width/depth/height.
    for m in re.finditer(r'^  "?([a-z][a-z0-9-]*)"?: \{\n(.*?)^  \},', src, re.M | re.S):
        key, body = m.group(1), m.group(2)
        w = re.search(r"width: ([\d.]+)", body)
        d = re.search(r"depth: ([\d.]+)", body)
        h = re.search(r"height: ([\d.]+|SUNLIGHT_HEIGHT)", body)
        if w and d and h:
            height = 5.0 if h.group(1) == "SUNLIGHT_HEIGHT" else float(h.group(1))
            result[key] = (float(w.group(1)), float(d.group(1)), height)
    return result


def radial(draw_img, cx, cy, rx, ry, color, alpha):
    layer = Image.new("RGBA", draw_img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    steps = 28
    for i in range(steps, 0, -1):
        t = i / steps
        a = int(alpha * (1 - t) ** 1.6)
        d.ellipse([cx - rx * t, cy - ry * t, cx + rx * t, cy + ry * t], fill=color + (a,))
    draw_img.alpha_composite(layer)


def wall_bake(width_m, height_m):
    W, H = 2048, 1024
    img = Image.new("RGBA", (W, H), (238, 228, 210, 255))
    # Vertical ambient: brighter near ceiling diffusers, softer low.
    grad = Image.new("L", (1, H))
    for y in range(H):
        t = y / H  # 0 top
        grad.putpixel((0, y), int(255 - 46 * t))
    img = Image.composite(Image.new("RGBA", (W, H), (252, 244, 228, 255)),
                          Image.new("RGBA", (W, H), (206, 192, 168, 255)),
                          grad.resize((W, H)))
    # Spotlight arch scallops along the hanging line (every ~3.4 m).
    n = max(2, round(width_m / 3.4))
    for i in range(n):
        cx = W * (i + 0.5) / n
        radial(img, cx, H * 0.30, W / n * 0.62, H * 0.46, (255, 236, 200), 150)
        radial(img, cx, H * 0.22, W / n * 0.34, H * 0.30, (255, 244, 218), 130)
    # Skirting contact shading at the foot.
    shade = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(shade)
    for y in range(H):
        t = y / H
        if t > 0.90:
            d.line([(0, y), (W, y)], fill=(70, 60, 48, int(120 * (t - 0.90) / 0.10)))
    img.alpha_composite(shade)
    # Corner falloff left/right.
    vig = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(vig)
    edge = int(W * 0.06)
    for x in range(edge):
        a = int(70 * (1 - x / edge))
        d.line([(x, 0), (x, H)], fill=(80, 70, 56, a))
        d.line([(W - 1 - x, 0), (W - 1 - x, H)], fill=(80, 70, 56, a))
    img.alpha_composite(vig)
    return img.convert("RGB").filter(ImageFilter.GaussianBlur(6))


def floor_bake(width_m, depth_m):
    W, H = 1024, 1024
    img = Image.new("RGBA", (W, H), (196, 178, 152, 255))
    # Warm pools along both long edges (under the hanging walls).
    n = max(2, round(width_m / 3.4))
    for i in range(n):
        cx = W * (i + 0.5) / n
        radial(img, cx, H * 0.10, W / n * 0.7, H * 0.20, (255, 232, 196), 110)
        radial(img, cx, H * 0.90, W / n * 0.7, H * 0.20, (255, 232, 196), 110)
    radial(img, W / 2, H / 2, W * 0.55, H * 0.5, (255, 240, 214), 70)
    # Edge AO.
    vig = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(vig)
    edge = int(W * 0.07)
    for x in range(edge):
        a = int(90 * (1 - x / edge))
        d.line([(x, 0), (x, H)], fill=(60, 50, 40, a))
        d.line([(W - 1 - x, 0), (W - 1 - x, H)], fill=(60, 50, 40, a))
        d.line([(0, x), (W, x)], fill=(60, 50, 40, a))
        d.line([(0, H - 1 - x), (W, H - 1 - x)], fill=(60, 50, 40, a))
    img.alpha_composite(vig)
    return img.convert("RGB").filter(ImageFilter.GaussianBlur(8))


def ceiling_bake(width_m, depth_m):
    W, H = 1024, 1024
    img = Image.new("RGBA", (W, H), (226, 214, 192, 255))
    cols = max(1, round(width_m / 7))
    rows = max(1, round(depth_m / 7))
    for i in range(cols):
        for j in range(rows):
            cx = W * (i + 0.5) / cols
            cy = H * (j + 0.5) / rows
            radial(img, cx, cy, W / cols * 0.52, H / rows * 0.52, (255, 248, 232), 170)
    return img.convert("RGB").filter(ImageFilter.GaussianBlur(10))


def main():
    all_layouts = layouts()
    print(f"{len(all_layouts)} layouts")
    for key, (w, d, h) in sorted(all_layouts.items()):
        wall_bake(w, h).save(os.path.join(OUT, f"{key}-wall.jpg"), quality=86)
        floor_bake(w, d).save(os.path.join(OUT, f"{key}-floor.jpg"), quality=86)
        ceiling_bake(w, d).save(os.path.join(OUT, f"{key}-ceiling.jpg"), quality=86)
        print(key, w, d, h)
    wall_bake(6, 3).save(os.path.join(OUT, "partition.jpg"), quality=86)


if __name__ == "__main__":
    main()
