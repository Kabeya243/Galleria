// Gallery finish layer (Dec 2026, Artplacer reference pass): the
// shared procedural surfaces and architectural details that make a
// room read as a real gallery instead of flat white boxes. Warm
// off-white plaster with a fine roller grain, grey skirting boards,
// black track rails with cylindrical spots high on the walls, soft
// arch light patches, cream coffered ceilings and satin parquet.
// Everything is generated locally on canvas, no external assets, and
// nothing here moves a wall: finishes only, layouts untouched.

import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  Color,
  CylinderGeometry,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  SpotLight,
  Object3D,
  type Texture,
} from "three";
import type { HangWallFace } from "@/lib/sunlight-elements";

export const WARM_WALL = "#f4eee3";
export const WARM_CEILING = "#f1eadd";
export const SKIRTING_GREY = "#7d7a73";
export const TRACK_BLACK = "#17181a";
export const SPOT_WARM = "#ffe3ba";

// Deterministic pseudo-random so textures are stable between loads.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvasTex(
  size: number,
  draw: (g: CanvasRenderingContext2D, s: number) => void,
  srgb = true,
): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  draw(c.getContext("2d")!, size);
  const t = new CanvasTexture(c);
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

let plasterBumpBase: CanvasTexture | null = null;
// Photographic plaster, v2 (Dec 2026): seamless 1024 tile (one tile =
// 2 m) drawn with wrap-around so no repeat grid ever shows. Fine
// multi-octave grain and speckle like the reference close-up, faint
// roller streaks, very low-contrast broad undulation (the v1 blobs
// read as stains at wall scale and are gone).
function wrappedBlob(g: CanvasRenderingContext2D, s: number, x: number, y: number, r: number, rgba: string) {
  for (const dx of [-s, 0, s]) for (const dy of [-s, 0, s]) {
    const grad = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
    grad.addColorStop(0, rgba);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.beginPath(); g.arc(x + dx, y + dy, r, 0, 7); g.fill();
  }
}

export function plasterBump(repeatX: number, repeatY: number): CanvasTexture {
  if (!plasterBumpBase) {
    const rand = rng(20261217);
    plasterBumpBase = canvasTex(1024, (g, s) => {
      g.fillStyle = "#808080";
      g.fillRect(0, 0, s, s);
      // Broad hand-troweled undulation, barely there.
      for (let i = 0; i < 70; i++) {
        const v = rand() < 0.5 ? "255,255,255" : "40,40,40";
        wrappedBlob(g, s, rand() * s, rand() * s, 60 + rand() * 220, `rgba(${v},${0.02 + rand() * 0.025})`);
      }
      // Roller streaks: faint vertical bands, wrapped.
      for (let i = 0; i < 60; i++) {
        const x = rand() * s, w = 3 + rand() * 12;
        g.fillStyle = `rgba(${rand() < 0.5 ? "255,255,255" : "50,50,50"},${0.015 + rand() * 0.025})`;
        for (const dx of [-s, 0, s]) g.fillRect(x + dx, 0, w, s);
      }
      // Dense fine speckle at photographic scale, wrapped by modulo.
      for (let i = 0; i < 90000; i++) {
        const v = rand();
        g.fillStyle = v < 0.5 ? `rgba(255,255,255,${0.05 + rand() * 0.11})` : `rgba(30,28,25,${0.05 + rand() * 0.11})`;
        const x = rand() * s, y = rand() * s, r = 0.7 + rand() * 0.9;
        g.fillRect(x, y, r, r);
        if (x < 2) g.fillRect(x + s, y, r, r);
        if (y < 2) g.fillRect(x, y + s, r, r);
      }
      // Tiny pits and mineral flecks.
      for (let i = 0; i < 900; i++) {
        g.fillStyle = `rgba(35,32,28,${0.08 + rand() * 0.1})`;
        g.beginPath(); g.arc(rand() * s, rand() * s, 0.5 + rand() * 0.9, 0, 7); g.fill();
      }
    }, false);
  }
  const t = plasterBumpBase.clone();
  t.repeat.set(Math.max(0.5, repeatX), Math.max(0.5, repeatY));
  t.needsUpdate = true;
  return t;
}

// Warm plaster colour map v2: seamless 1024, photographic subtlety.
// Almost flat warm off-white with whisper-low mottling, fine mineral
// speckle and the faintest warm stains, so the baked light (not the
// albedo) carries the modelling, like the reference.
export function plasterMap(baseHex: string, repeatX: number, repeatY: number): CanvasTexture {
  const rand = rng(99173);
  const base = new Color(baseHex);
  const t = canvasTex(1024, (g, s) => {
    g.fillStyle = `#${base.getHexString()}`;
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 80; i++) {
      const warm = rand() < 0.62;
      wrappedBlob(g, s, rand() * s, rand() * s, 50 + rand() * 240,
        warm ? `rgba(214,192,158,${0.008 + rand() * 0.016})` : `rgba(255,255,252,${0.008 + rand() * 0.016})`);
    }
    // Faint warm age stains, very dilute.
    for (let i = 0; i < 14; i++) {
      wrappedBlob(g, s, rand() * s, rand() * s, 30 + rand() * 90, `rgba(186,160,120,${0.01 + rand() * 0.015})`);
    }
    for (let i = 0; i < 60000; i++) {
      g.fillStyle = rand() < 0.5 ? `rgba(120,104,82,${0.015 + rand() * 0.035})` : `rgba(255,255,255,${0.015 + rand() * 0.035})`;
      const x = rand() * s, y = rand() * s, r = 0.7 + rand() * 0.8;
      g.fillRect(x, y, r, r);
      if (x < 2) g.fillRect(x + s, y, r, r);
      if (y < 2) g.fillRect(x, y + s, r, r);
    }
  });
  t.repeat.set(Math.max(0.5, repeatX), Math.max(0.5, repeatY));
  return t;
}

let parquetBase: CanvasTexture | null = null;
// Satin staggered-plank parquet, warm medium brown, visible grain,
// thin dark joints. One tile = 4 m, planks about 1.3 m x 0.16 m.
export function parquetMap(repeatX: number, repeatY: number): CanvasTexture {
  if (!parquetBase) {
    const rand = rng(4451);
    parquetBase = canvasTex(1024, (g, s) => {
      const rows = 8;
      const rh = s / rows;
      for (let r = 0; r < rows; r++) {
        let x = -rand() * 260;
        while (x < s) {
          const len = 300 + rand() * 240;
          const tone = 0.86 + rand() * 0.3;
          const base = new Color("#8a5a33").multiplyScalar(tone);
          g.fillStyle = `#${base.getHexString()}`;
          g.fillRect(x, r * rh, len, rh);
          // Grain lines along the plank.
          for (let i = 0; i < 26; i++) {
            const gy = r * rh + rand() * rh;
            g.strokeStyle = `rgba(${rand() < 0.6 ? "58,34,16" : "196,138,84"},${0.08 + rand() * 0.16})`;
            g.lineWidth = 0.8 + rand() * 1.6;
            g.beginPath();
            g.moveTo(x, gy);
            for (let px = 0; px <= len; px += 40) g.lineTo(x + px, gy + Math.sin(px / 90 + rand() * 6) * 2.2);
            g.stroke();
          }
          // Occasional knot.
          if (rand() < 0.3) {
            const kx = x + rand() * len, ky = r * rh + rh / 2;
            const grad = g.createRadialGradient(kx, ky, 0, kx, ky, 9);
            grad.addColorStop(0, "rgba(46,26,12,0.75)");
            grad.addColorStop(1, "rgba(46,26,12,0)");
            g.fillStyle = grad;
            g.beginPath(); g.arc(kx, ky, 9, 0, 7); g.fill();
          }
          // Joints.
          g.fillStyle = "rgba(30,18,9,0.85)";
          g.fillRect(x + len - 2, r * rh, 2, rh);
          x += len;
        }
        g.fillStyle = "rgba(30,18,9,0.9)";
        g.fillRect(0, r * rh - 1.5, s, 3);
      }
    });
  }
  const t = parquetBase.clone();
  t.repeat.set(Math.max(0.5, repeatX), Math.max(0.5, repeatY));
  t.needsUpdate = true;
  return t;
}

let archBase: CanvasTexture | null = null;
// Soft arch / scallop light patch decal (Low quality fallback and a
// gentle boost under real spots): a warm radial gradient, brightest
// at the top, fading down like a spot cone hitting the wall.
export function archTexture(): CanvasTexture {
  if (!archBase) {
    archBase = canvasTex(256, (g, s) => {
      const grad = g.createRadialGradient(s / 2, s * 0.16, 4, s / 2, s * 0.42, s * 0.62);
      grad.addColorStop(0, "rgba(255,232,196,0.85)");
      grad.addColorStop(0.45, "rgba(255,224,178,0.38)");
      grad.addColorStop(1, "rgba(255,220,170,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, s, s);
    });
    archBase.wrapS = archBase.wrapT = ClampToEdgeWrapping;
  }
  return archBase;
}

const skirtingMat = () => new MeshStandardMaterial({ color: SKIRTING_GREY, roughness: 0.62, metalness: 0.04 });
const trackMat = () => new MeshStandardMaterial({ color: TRACK_BLACK, roughness: 0.42, metalness: 0.55 });

// One skirting board along a hang-wall face: 9 cm high, 1.8 cm proud
// of the wall, with a slightly darker top lip so it catches light
// like the reference's continuous grey plinth line.
export function skirtingForFace(face: HangWallFace): Group {
  const group = new Group();
  const len = face.halfLen * 2;
  const angle = Math.atan2(face.nz, face.nx); // rotation so +z faces along normal
  const board = new Mesh(new BoxGeometry(len, 0.12, 0.02), skirtingMat());
  board.position.set(face.cx + face.nx * 0.01, 0.06, face.cz + face.nz * 0.01);
  board.rotation.y = Math.PI / 2 - angle;
  board.receiveShadow = true;
  group.add(board);
  const lip = new Mesh(new BoxGeometry(len, 0.012, 0.024), new MeshStandardMaterial({ color: "#76736c", roughness: 0.55 }));
  lip.position.set(face.cx + face.nx * 0.013, 0.123, face.cz + face.nz * 0.013);
  lip.rotation.y = board.rotation.y;
  group.add(lip);
  return group;
}

// Track rail high on a wall face plus cylindrical spot heads aimed
// down at the hanging line. `heads` are offsets along the wall axis
// (metres from face centre); each head gets a real SpotLight when
// `lights` is true, otherwise just the fixture and an arch decal.
export function trackForFace(
  face: HangWallFace,
  railY: number,
  heads: number[],
  opts: { lights: boolean; intensity: number; archOpacity: number },
): Group {
  const group = new Group();
  const len = face.halfLen * 2;
  const angle = Math.atan2(face.nz, face.nx);
  const rotY = Math.PI / 2 - angle;
  const rail = new Mesh(new BoxGeometry(len, 0.035, 0.035), trackMat());
  rail.position.set(face.cx + face.nx * 0.16, railY, face.cz + face.nz * 0.16);
  rail.rotation.y = rotY;
  group.add(rail);
  // Slim suspension rods up to the ceiling line where the rail sits
  // below it, like the reference's thin hangers.
  for (const off of [-len / 2 + 0.4, 0, len / 2 - 0.4]) {
    const rod = new Mesh(new CylinderGeometry(0.006, 0.006, 0.34, 6), trackMat());
    rod.position.set(
      face.cx + face.ax * off + face.nx * 0.16,
      railY + 0.17,
      face.cz + face.az * off + face.nz * 0.16,
    );
    group.add(rod);
  }
  const headGeo = new CylinderGeometry(0.045, 0.055, 0.17, 20);
  const lensGeo = new CylinderGeometry(0.04, 0.04, 0.012, 20);
  for (const off of heads) {
    const hx = face.cx + face.ax * off + face.nx * 0.2;
    const hz = face.cz + face.az * off + face.nz * 0.2;
    const head = new Mesh(headGeo, trackMat());
    head.position.set(hx, railY - 0.09, hz);
    // Tilt the cylinder toward the wall artwork line (about 32 deg).
    head.rotation.set(0, rotY, 0);
    head.rotateX(0.62);
    head.castShadow = true;
    group.add(head);
    const lens = new Mesh(lensGeo, new MeshBasicMaterial({ color: "#fff1d6" }));
    lens.position.set(hx - face.nx * 0.045, railY - 0.155, hz - face.nz * 0.045);
    lens.rotation.set(0, rotY, 0);
    lens.rotateX(0.62);
    group.add(lens);
    // Arch light patch on the wall under the head.
    if (opts.archOpacity > 0) {
      const arch = new Mesh(
        new PlaneGeometry(2.5, 2.9),
        new MeshBasicMaterial({
          map: archTexture(),
          transparent: true,
          opacity: opts.archOpacity,
          blending: AdditiveBlending,
          depthWrite: false,
        }),
      );
      arch.position.set(
        face.cx + face.ax * off + face.nx * 0.012,
        Math.max(1.15, railY - 1.28),
        face.cz + face.az * off + face.nz * 0.012,
      );
      arch.rotation.y = rotY;
      arch.renderOrder = 2;
      group.add(arch);
    }
    if (opts.lights) {
      const spot = new SpotLight(SPOT_WARM, opts.intensity, 9, 0.62, 0.95, 1.35);
      spot.position.set(hx, railY - 0.12, hz);
      const target = new Object3D();
      target.position.set(face.cx + face.ax * off, 1.55, face.cz + face.az * off);
      group.add(target);
      spot.target = target;
      group.add(spot);
    }
  }
  return group;
}

// Ceiling coffers + bright diffuser panels + downlights for a plain
// rectangular ceiling: recessed frames with a light trim and emissive
// diffuser planes, laid in a grid that respects the room size.
export function ceilingCoffers(width: number, depth: number, height: number, centerZ: number): Group {
  const group = new Group();
  const cols = Math.max(1, Math.round(width / 7));
  const rows = Math.max(1, Math.round(depth / 7));
  const cw = (width * 0.72) / cols;
  const cd = (depth * 0.72) / rows;
  const trimMat = new MeshStandardMaterial({ color: "#e7dfcf", roughness: 0.7 });
  const diffuserMat = new MeshBasicMaterial({ color: "#fff8ec" });
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = (i - (cols - 1) / 2) * (width / cols);
      const z = centerZ + (j - (rows - 1) / 2) * (depth / rows);
      const diffuser = new Mesh(new PlaneGeometry(cw, cd), diffuserMat);
      diffuser.rotation.x = Math.PI / 2;
      diffuser.position.set(x, height - 0.02, z);
      group.add(diffuser);
      // Trim frame around the diffuser.
      const t = 0.07;
      for (const [w, d, ox, oz] of [
        [cw + t * 2, t, 0, -cd / 2 - t / 2],
        [cw + t * 2, t, 0, cd / 2 + t / 2],
        [t, cd, -cw / 2 - t / 2, 0],
        [t, cd, cw / 2 + t / 2, 0],
      ] as const) {
        const bar = new Mesh(new BoxGeometry(w, 0.05, d), trimMat);
        bar.position.set(x + ox, height - 0.035, z + oz);
        group.add(bar);
      }
      // Small round downlight beside each coffer.
      const down = new Mesh(
        new CylinderGeometry(0.055, 0.065, 0.03, 18),
        new MeshStandardMaterial({ color: "#2a2b2d", roughness: 0.4, metalness: 0.5 }),
      );
      down.position.set(x + width / cols / 2 - 0.5, height - 0.02, z);
      group.add(down);
      const bulb = new Mesh(new CylinderGeometry(0.04, 0.04, 0.01, 18), new MeshBasicMaterial({ color: "#ffedd0" }));
      bulb.position.set(down.position.x, height - 0.038, z);
      group.add(bulb);
    }
  }
  return group;
}

// Warm ambient wash, the 3500 K feel: a low hemisphere light so
// whites read cream, never blue, without flattening the spots.
export function warmAmbient(intensity = 0.32): HemisphereLight {
  return new HemisphereLight("#ffedd6", "#8a7a63", intensity);
}

export function disposeFinishGroup(group: Group) {
  group.traverse((obj) => {
    const mesh = obj as Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      const mat = mesh.material as MeshStandardMaterial;
      if (mat && !Array.isArray(mat)) {
        if (mat.map && mat.map !== archBase) mat.map.dispose();
        mat.dispose();
      }
    }
  });
  group.removeFromParent();
}

export type { Texture };
