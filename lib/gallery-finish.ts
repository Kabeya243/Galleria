// Gallery finish layer (Dec 2026, Artplacer reference pass): the
// shared procedural surfaces and architectural details that make a
// room read as a real gallery instead of flat white boxes. Warm
// off-white plaster with a fine roller grain, grey skirting boards,
// black track rails with cylindrical spots high on the walls, soft
// arch light patches, cream coffered ceilings, satin parquet
// and faint volumetric beams under the spot heads.
// Photographic CC0 maps (Poly Haven, see public/textures/
// ATTRIBUTION.md) carry the close grain; procedural canvas maps
// remain the fallback. Nothing here moves a wall: finishes only.

import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  ShaderMaterial,
  SRGBColorSpace,
  SpotLight,
  TextureLoader,
  Vector3,
  Object3D,
  type Texture,
} from "three";
import type { HangWallFace } from "@/lib/sunlight-elements";

export const WARM_WALL = "#f2e9d8";
export const WARM_CEILING = "#eadfc9";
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


// Photographic CC0 texture sets (Poly Haven): white stucco for
// plaster walls/ceilings, rectangular parquet for wood floors.
// Loaded lazily, cloned per repeat; the procedural maps above stay
// as the instant fallback while the photo maps stream in.
const photoLoader = typeof window !== "undefined" ? new TextureLoader() : null;
const photoCache = new Map<string, Texture>();
const photoClones = new Map<string, Texture[]>();

function photoTexture(file: string, srgb: boolean, repeatX: number, repeatY: number): Texture | null {
  if (!photoLoader) return null;
  let base = photoCache.get(file);
  if (!base) {
    base = photoLoader.load(`/textures/${file}`, (t) => {
      t.needsUpdate = true;
      // Clones made before the image arrived share the source but
      // keep their own version: bump them so they upload too.
      for (const clone of photoClones.get(file) ?? []) clone.needsUpdate = true;
    });
    base.wrapS = RepeatWrapping;
    base.wrapT = RepeatWrapping;
    base.anisotropy = 8;
    if (srgb) base.colorSpace = SRGBColorSpace;
    photoCache.set(file, base);
  }
  const tex = base.clone();
  tex.repeat.set(Math.max(0.25, repeatX), Math.max(0.25, repeatY));
  tex.needsUpdate = true;
  const clones = photoClones.get(file) ?? [];
  clones.push(tex);
  photoClones.set(file, clones);
  return tex;
}

export function stuccoMaps(repeatX: number, repeatY: number) {
  return {
    map: photoTexture("stucco-diff.jpg", true, repeatX, repeatY),
    normalMap: photoTexture("stucco-normal.jpg", false, repeatX, repeatY),
    roughnessMap: photoTexture("stucco-rough.jpg", false, repeatX, repeatY),
  };
}

export function parquetPhotoMaps(repeatX: number, repeatY: number) {
  return {
    map: photoTexture("parquet-diff.jpg", true, repeatX, repeatY),
    normalMap: photoTexture("parquet-normal.jpg", false, repeatX, repeatY),
  };
}

// Photographic plaster, v3 (Dec 2026): seamless 1024 tile (one tile =
// 2 m). A tileable multi-octave value-noise field drives colour, bump
// and roughness from the same data, so the three maps agree: raised
// orange-peel grain, broad hand-troweled undulation, fine mineral
// speckle, faint vertical roller streaks and very dilute warm age
// stains. Every drawn feature wraps around the tile edges, so no
// repeat grid or seam ever shows. The baked light, not the albedo,
// carries the modelling, like the reference.
const PLASTER_SIZE = 1024;

interface PlasterStreak {
  x: number;
  w: number;
  light: boolean;
  alpha: number;
}
interface PlasterStain {
  x: number;
  y: number;
  r: number;
  alpha: number;
  drip: number;
}
interface PlasterPit {
  x: number;
  y: number;
  r: number;
  alpha: number;
  warm: boolean;
}
interface PlasterField {
  height: Float32Array;
  mottle: Float32Array;
  grain: Float32Array;
  streaks: PlasterStreak[];
  stains: PlasterStain[];
  pits: PlasterPit[];
}

let plasterFieldCache: PlasterField | null = null;

// Tileable value noise: lattice points wrap modulo the octave
// frequency, so the field is seamless at every scale. Output is
// normalised to roughly -1..1.
function tileableNoise(
  rand: () => number,
  size: number,
  octaves: [number, number][],
): Float32Array {
  const out = new Float32Array(size * size);
  for (const [freq, amp] of octaves) {
    const grid = new Float32Array(freq * freq);
    for (let i = 0; i < grid.length; i++) grid[i] = rand();
    const scale = freq / size;
    // Column lattice indices and weights are the same for every row.
    const col0 = new Int32Array(size);
    const col1 = new Int32Array(size);
    const colW = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const gx = x * scale;
      const x0 = Math.floor(gx);
      const fx = gx - x0;
      col0[x] = x0 % freq;
      col1[x] = (x0 + 1) % freq;
      colW[x] = fx * fx * (3 - 2 * fx);
    }
    for (let y = 0; y < size; y++) {
      const gy = y * scale;
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const sy = fy * fy * (3 - 2 * fy);
      const row0 = (y0 % freq) * freq;
      const row1 = ((y0 + 1) % freq) * freq;
      const base = y * size;
      for (let x = 0; x < size; x++) {
        const c0 = col0[x];
        const c1 = col1[x];
        const sx = colW[x];
        const top = grid[row0 + c0] + (grid[row0 + c1] - grid[row0 + c0]) * sx;
        const bot = grid[row1 + c0] + (grid[row1 + c1] - grid[row1 + c0]) * sx;
        out[base + x] += (top + (bot - top) * sy) * amp;
      }
    }
  }
  let mean = 0;
  for (let i = 0; i < out.length; i++) mean += out[i];
  mean /= out.length;
  let varSum = 0;
  for (let i = 0; i < out.length; i++) varSum += (out[i] - mean) ** 2;
  const std = Math.sqrt(varSum / out.length) || 1;
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.max(-1, Math.min(1, (out[i] - mean) / (std * 2.2)));
  }
  return out;
}

function plasterField(): PlasterField {
  if (plasterFieldCache) return plasterFieldCache;
  const rand = rng(20261217);
  const s = PLASTER_SIZE;
  // Height: broad undulation down to fine orange-peel grain.
  const height = tileableNoise(rand, s, [
    [3, 0.3], [6, 0.24], [12, 0.18], [24, 0.13],
    [48, 0.09], [96, 0.06], [192, 0.045], [384, 0.03],
  ]);
  // Colour mottling lives at broader scales than the relief.
  const mottle = tileableNoise(rand, s, [
    [2, 0.45], [4, 0.3], [8, 0.16], [16, 0.09],
  ]);
  // Per-pixel mineral grain, the finest scale.
  const grain = new Float32Array(s * s);
  for (let i = 0; i < grain.length; i++) grain[i] = rand() * 2 - 1;
  const streaks: PlasterStreak[] = [];
  for (let i = 0; i < 52; i++) {
    streaks.push({
      x: rand() * s,
      w: 14 + rand() * 64,
      light: rand() < 0.55,
      alpha: 0.012 + rand() * 0.02,
    });
  }
  const stains: PlasterStain[] = [];
  for (let i = 0; i < 18; i++) {
    stains.push({
      x: rand() * s,
      y: rand() * s,
      r: 40 + rand() * 170,
      alpha: 0.012 + rand() * 0.02,
      drip: rand() < 0.3 ? 60 + rand() * 180 : 0,
    });
  }
  const pits: PlasterPit[] = [];
  for (let i = 0; i < 3200; i++) {
    pits.push({
      x: rand() * s,
      y: rand() * s,
      r: 0.5 + rand() * 1.1,
      alpha: 0.05 + rand() * 0.11,
      warm: rand() < 0.6,
    });
  }
  plasterFieldCache = { height, mottle, grain, streaks, stains, pits };
  return plasterFieldCache;
}

// Wrap offsets needed for a feature of radius r centred at v, so
// edge-crossing features continue on the opposite side of the tile.
function wrapOffsets(v: number, r: number, s: number): number[] {
  const o = [0];
  if (v < r) o.push(s);
  if (v > s - r) o.push(-s);
  return o;
}

function wrappedBlob(
  g: CanvasRenderingContext2D,
  s: number,
  x: number,
  y: number,
  r: number,
  rgba: string,
) {
  for (const dx of wrapOffsets(x, r, s)) {
    for (const dy of wrapOffsets(y, r, s)) {
      const grad = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
      grad.addColorStop(0, rgba);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grad;
      g.beginPath();
      g.arc(x + dx, y + dy, r, 0, 7);
      g.fill();
    }
  }
}

// Soft vertical roller bands with feathered edges, wrapped.
function drawPlasterStreaks(
  g: CanvasRenderingContext2D,
  s: number,
  f: PlasterField,
  rgbFor: (st: PlasterStreak) => string,
  alphaScale = 1,
) {
  for (const st of f.streaks) {
    const rgb = rgbFor(st);
    const a = st.alpha * alphaScale;
    for (const dx of wrapOffsets(st.x, st.w / 2, s)) {
      const x0 = st.x + dx - st.w / 2;
      const grad = g.createLinearGradient(x0, 0, x0 + st.w, 0);
      grad.addColorStop(0, `rgba(${rgb},0)`);
      grad.addColorStop(0.5, `rgba(${rgb},${a})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.fillRect(x0, 0, st.w, s);
    }
  }
}

// Dilute warm age stains, a few with a faint drip tail below.
function drawPlasterStains(
  g: CanvasRenderingContext2D,
  s: number,
  f: PlasterField,
  rgb: string,
  alphaScale = 1,
) {
  for (const st of f.stains) {
    wrappedBlob(g, s, st.x, st.y, st.r, `rgba(${rgb},${st.alpha * alphaScale})`);
    if (st.drip > 0) {
      const w = st.r * 0.32;
      for (const dx of wrapOffsets(st.x, w / 2, s)) {
        for (const dy of wrapOffsets(st.y + st.drip / 2, st.drip / 2, s)) {
          const grad = g.createLinearGradient(0, st.y + dy, 0, st.y + dy + st.drip);
          grad.addColorStop(0, `rgba(${rgb},${st.alpha * 0.8 * alphaScale})`);
          grad.addColorStop(1, `rgba(${rgb},0)`);
          g.fillStyle = grad;
          g.fillRect(st.x + dx - w / 2, st.y + dy, w, st.drip);
        }
      }
    }
  }
}

function drawPlasterPits(
  g: CanvasRenderingContext2D,
  s: number,
  f: PlasterField,
  rgbFor: (pit: PlasterPit) => string,
) {
  for (const pit of f.pits) {
    g.fillStyle = `rgba(${rgbFor(pit)},${pit.alpha})`;
    for (const dx of wrapOffsets(pit.x, 2, s)) {
      for (const dy of wrapOffsets(pit.y, 2, s)) {
        g.beginPath();
        g.arc(pit.x + dx, pit.y + dy, pit.r, 0, 7);
        g.fill();
      }
    }
  }
}

// Shared plaster renderer: per-pixel field first, drawn features on
// top, so colour, bump and roughness stay in register.
function plasterBaseTexture(
  srgb: boolean,
  paintPixel: (
    d: Uint8ClampedArray,
    o: number,
    height: number,
    mottle: number,
    grain: number,
  ) => void,
  overlay: (g: CanvasRenderingContext2D, s: number, f: PlasterField) => void,
): CanvasTexture {
  return canvasTex(PLASTER_SIZE, (g, s) => {
    const f = plasterField();
    const img = g.createImageData(s, s);
    const d = img.data;
    for (let i = 0; i < f.height.length; i++) {
      paintPixel(d, i * 4, f.height[i], f.mottle[i], f.grain[i]);
      d[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    overlay(g, s, f);
  }, srgb);
}

function cloneWithRepeat(
  base: CanvasTexture,
  repeatX: number,
  repeatY: number,
): CanvasTexture {
  const t = base.clone();
  t.repeat.set(Math.max(0.5, repeatX), Math.max(0.5, repeatY));
  t.needsUpdate = true;
  return t;
}

let plasterBumpBase: CanvasTexture | null = null;
export function plasterBump(repeatX: number, repeatY: number): CanvasTexture {
  if (!plasterBumpBase) {
    plasterBumpBase = plasterBaseTexture(
      false,
      (d, o, h, m, gr) => {
        const v = 128 + h * 34 + m * 7 + gr * 13;
        d[o] = v;
        d[o + 1] = v;
        d[o + 2] = v;
      },
      (g, s, f) => {
        drawPlasterStreaks(g, s, f, (st) => (st.light ? "255,255,255" : "45,42,38"), 0.9);
        drawPlasterPits(g, s, f, (pit) => (pit.warm ? "35,32,28" : "235,232,226"));
      },
    );
  }
  return cloneWithRepeat(plasterBumpBase, repeatX, repeatY);
}

let plasterRoughnessBase: CanvasTexture | null = null;
// Roughness companion to plasterBump, same field: matte overall,
// roller bands and stains a touch smoother so grazing light breaks
// up instead of reading as one flat sheen. Values sit near 0.95, so
// it composes with a material roughness around 0.94 as before.
export function plasterRoughness(repeatX: number, repeatY: number): CanvasTexture {
  if (!plasterRoughnessBase) {
    plasterRoughnessBase = plasterBaseTexture(
      false,
      (d, o, h, m, gr) => {
        const v = 243 - h * 9 - m * 5 + gr * 7;
        d[o] = v;
        d[o + 1] = v;
        d[o + 2] = v;
      },
      (g, s, f) => {
        drawPlasterStreaks(g, s, f, () => "205,205,205", 1.4);
        drawPlasterStains(g, s, f, "198,198,198", 1.2);
      },
    );
  }
  return cloneWithRepeat(plasterRoughnessBase, repeatX, repeatY);
}

const plasterMapCache = new Map<string, CanvasTexture>();
// Warm plaster colour map: almost flat warm cream with whisper-low
// mottling, fine mineral speckle and the faintest warm stains.
// Cached per base colour; clones share the one canvas.
export function plasterMap(baseHex: string, repeatX: number, repeatY: number): CanvasTexture {
  let base = plasterMapCache.get(baseHex);
  if (!base) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(baseHex.trim());
    const br = m ? parseInt(m[1], 16) : 242;
    const bg = m ? parseInt(m[2], 16) : 233;
    const bb = m ? parseInt(m[3], 16) : 216;
    base = plasterBaseTexture(
      true,
      (d, o, h, mo, gr) => {
        const shade = 1 + h * 0.028 + mo * 0.016 + gr * 0.012;
        d[o] = br * shade + mo * 5;
        d[o + 1] = bg * shade + mo * 2;
        d[o + 2] = bb * shade - mo * 6;
      },
      (g, s, f) => {
        drawPlasterStreaks(g, s, f, (st) =>
          st.light ? "255,250,238" : "176,158,128",
        );
        drawPlasterStains(g, s, f, "186,158,116");
        drawPlasterPits(g, s, f, (pit) =>
          pit.warm ? "122,104,80" : "255,255,252",
        );
      },
    );
    plasterMapCache.set(baseHex, base);
  }
  return cloneWithRepeat(base, repeatX, repeatY);
}

// Satin staggered-plank parquet, v2 (Dec 2026): one 1024 tile = 4 m,
// planks about 0.75 to 1.3 m long and 0.17 m wide, like the
// reference floor. One shared plank layout drives colour, bump and
// roughness, so joints and grain line up across maps. Planks that
// cross the tile edge are redrawn wrapped, so the floor tiles with
// no seam. Per-plank tone and hue variation, wavy grain streaks,
// fine pores, the odd knot, dark joints with a bevel highlight.
interface ParquetGrain {
  yFrac: number;
  phase: number;
  amp: number;
  wave: number;
  drift: number;
  dark: boolean;
  width: number;
  alpha: number;
}
interface ParquetPlank {
  x: number;
  y: number;
  len: number;
  h: number;
  tone: number;
  hueMix: number;
  grey: number;
  sheen: number;
  seed: number;
  grain: ParquetGrain[];
  knot: { x: number; y: number; r: number } | null;
}

let parquetLayoutCache: ParquetPlank[] | null = null;
function parquetLayout(s: number): ParquetPlank[] {
  if (parquetLayoutCache) return parquetLayoutCache;
  const rand = rng(4451);
  const rows = 24;
  const rh = s / rows;
  const planks: ParquetPlank[] = [];
  for (let r = 0; r < rows; r++) {
    let x = -rand() * 200;
    while (x < s) {
      const len = 190 + rand() * 150;
      const grain: ParquetGrain[] = [];
      const lines = 14 + Math.floor(rand() * 9);
      for (let i = 0; i < lines; i++) {
        grain.push({
          yFrac: 0.06 + rand() * 0.88,
          phase: rand() * 6.28,
          amp: 0.8 + rand() * 2.2,
          wave: 60 + rand() * 130,
          drift: (rand() - 0.5) * rh * 0.35,
          dark: rand() < 0.62,
          width: 0.7 + rand() * 1.5,
          alpha: 0.07 + rand() * 0.15,
        });
      }
      planks.push({
        x,
        y: r * rh,
        len,
        h: rh,
        tone: 0.87 + rand() * 0.26,
        hueMix: rand(),
        grey: rand() * 0.35,
        sheen: rand(),
        seed: Math.floor(rand() * 1e9),
        grain,
        knot:
          rand() < 0.22
            ? { x: 30 + rand() * (len - 60), y: rh * (0.3 + rand() * 0.4), r: 4 + rand() * 5 }
            : null,
      });
      x += len;
    }
  }
  parquetLayoutCache = planks;
  return planks;
}

function mixBytes(a: number[], b: number[], t: number): number[] {
  return a.map((v, i) => v + (b[i] - v) * t);
}

// Plank base colour: deep walnut brown through honey, some planks
// greyed a little, all warm.
function parquetPlankRgb(p: ParquetPlank): number[] {
  const mixed = mixBytes([111, 69, 37], [169, 118, 63], p.hueMix);
  const greyed = mixBytes(mixed, [138, 106, 74], p.grey);
  return greyed.map((v) => Math.min(255, v * p.tone));
}

// Grain streaks and pores for one plank copy at horizontal offset dx.
// Pore positions come from the plank seed, so colour and bump agree.
function drawParquetGrain(
  g: CanvasRenderingContext2D,
  p: ParquetPlank,
  dx: number,
  darkRgb: string,
  lightRgb: string,
  alphaScale: number,
) {
  for (const line of p.grain) {
    g.strokeStyle = `rgba(${line.dark ? darkRgb : lightRgb},${line.alpha * alphaScale})`;
    g.lineWidth = line.width;
    g.beginPath();
    for (let px = 0; px <= p.len; px += 20) {
      const yy =
        p.y +
        line.yFrac * p.h +
        Math.sin(px / line.wave + line.phase) * line.amp +
        (line.drift * px) / p.len;
      if (px === 0) g.moveTo(p.x + dx + px, yy);
      else g.lineTo(p.x + dx + px, yy);
    }
    g.stroke();
  }
  const rand = rng(p.seed);
  for (let i = 0; i < 46; i++) {
    const px = rand() * p.len;
    const py = p.y + rand() * p.h;
    const dash = 3 + rand() * 9;
    const alpha = 0.05 + rand() * 0.09;
    g.fillStyle = `rgba(${darkRgb},${alpha * alphaScale})`;
    g.fillRect(p.x + dx + px, py, dash, 0.9);
  }
  if (p.knot) {
    for (let ring = 3; ring >= 1; ring--) {
      g.strokeStyle = `rgba(${darkRgb},${0.16 * alphaScale + ring * 0.05})`;
      g.lineWidth = 1.1;
      g.beginPath();
      g.ellipse(
        p.x + dx + p.knot.x,
        p.y + p.knot.y,
        p.knot.r * ring * 1.7,
        p.knot.r * ring,
        0,
        0,
        7,
      );
      g.stroke();
    }
    g.fillStyle = `rgba(${darkRgb},${0.55 * alphaScale})`;
    g.beginPath();
    g.ellipse(p.x + dx + p.knot.x, p.y + p.knot.y, p.knot.r * 0.8, p.knot.r * 0.55, 0, 0, 7);
    g.fill();
  }
}

// Joint pass, drawn after every plank fill so no fill covers a joint:
// dark groove plus a 1 px bevel highlight just inside the plank.
// Row joints are drawn at y = 0 and y = s so the groove centred on
// the tile boundary stays whole when tiled.
function drawParquetJoints(
  g: CanvasRenderingContext2D,
  s: number,
  planks: ParquetPlank[],
  groove: string,
  bevel: string,
) {
  const rows = 24;
  const rh = s / rows;
  for (let r = 0; r <= rows; r++) {
    const y = r * rh;
    g.fillStyle = groove;
    g.fillRect(0, y - 1.5, s, 3);
    g.fillStyle = bevel;
    g.fillRect(0, y + 1.5, s, 1);
  }
  for (const p of planks) {
    for (const dx of [-s, 0, s]) {
      const jx = p.x + p.len + dx;
      if (jx < -4 || jx > s + 4) continue;
      g.fillStyle = groove;
      g.fillRect(jx - 1.5, p.y, 3, p.h);
      g.fillStyle = bevel;
      g.fillRect(jx + 1.5, p.y, 1, p.h);
    }
  }
}

let parquetBase: CanvasTexture | null = null;
export function parquetMap(repeatX: number, repeatY: number): CanvasTexture {
  if (!parquetBase) {
    parquetBase = canvasTex(1024, (g, s) => {
      const planks = parquetLayout(s);
      for (const p of planks) {
        const [r, gg, b] = parquetPlankRgb(p);
        for (const dx of [-s, 0, s]) {
          if (p.x + dx + p.len < 0 || p.x + dx > s) continue;
          g.fillStyle = `rgb(${r | 0},${gg | 0},${b | 0})`;
          g.fillRect(p.x + dx, p.y, p.len, p.h);
          // Soft crown across the plank width: darker edges, lit
          // middle, so each board reads as a separate piece of wood.
          const grad = g.createLinearGradient(0, p.y, 0, p.y + p.h);
          grad.addColorStop(0, "rgba(30,17,8,0.18)");
          grad.addColorStop(0.5, "rgba(255,236,205,0.07)");
          grad.addColorStop(1, "rgba(30,17,8,0.2)");
          g.fillStyle = grad;
          g.fillRect(p.x + dx, p.y, p.len, p.h);
          drawParquetGrain(g, p, dx, "52,30,14", "214,160,100", 1);
        }
      }
      drawParquetJoints(g, s, planks, "rgba(34,20,10,0.88)", "rgba(232,192,140,0.2)");
    });
  }
  return cloneWithRepeat(parquetBase, repeatX, repeatY);
}

let parquetBumpBase: CanvasTexture | null = null;
// Relief companion to parquetMap, same layout: plank crowns, grain
// grooves and deep joint lines. Use with a small bumpScale, around
// 0.02 to 0.04, so the relief stays photographic.
export function parquetBump(repeatX: number, repeatY: number): CanvasTexture {
  if (!parquetBumpBase) {
    parquetBumpBase = canvasTex(1024, (g, s) => {
      const planks = parquetLayout(s);
      g.fillStyle = "#8c8c8c";
      g.fillRect(0, 0, s, s);
      for (const p of planks) {
        const v = Math.round(132 + (p.tone - 1) * 55 + p.hueMix * 10);
        for (const dx of [-s, 0, s]) {
          if (p.x + dx + p.len < 0 || p.x + dx > s) continue;
          g.fillStyle = `rgb(${v},${v},${v})`;
          g.fillRect(p.x + dx, p.y, p.len, p.h);
          const grad = g.createLinearGradient(0, p.y, 0, p.y + p.h);
          grad.addColorStop(0, "rgba(0,0,0,0.22)");
          grad.addColorStop(0.5, "rgba(255,255,255,0.1)");
          grad.addColorStop(1, "rgba(0,0,0,0.24)");
          g.fillStyle = grad;
          g.fillRect(p.x + dx, p.y, p.len, p.h);
          drawParquetGrain(g, p, dx, "38,38,38", "215,215,215", 0.8);
        }
      }
      drawParquetJoints(g, s, planks, "rgba(12,12,12,0.92)", "rgba(232,232,232,0.55)");
    }, false);
  }
  return cloneWithRepeat(parquetBumpBase, repeatX, repeatY);
}

let parquetRoughnessBase: CanvasTexture | null = null;
// Satin sheen companion: each plank carries its own polish level so
// reflections break board by board, joints stay rough. Values centre
// near 0.65, so pair with material roughness 1, or keep the capped
// floor roughness and accept a glossier satin.
export function parquetRoughness(repeatX: number, repeatY: number): CanvasTexture {
  if (!parquetRoughnessBase) {
    parquetRoughnessBase = canvasTex(1024, (g, s) => {
      const planks = parquetLayout(s);
      g.fillStyle = "#a6a6a6";
      g.fillRect(0, 0, s, s);
      for (const p of planks) {
        const v = Math.round(136 + p.sheen * 66);
        for (const dx of [-s, 0, s]) {
          if (p.x + dx + p.len < 0 || p.x + dx > s) continue;
          g.fillStyle = `rgb(${v},${v},${v})`;
          g.fillRect(p.x + dx, p.y, p.len, p.h);
          drawParquetGrain(g, p, dx, "225,225,225", "120,120,120", 0.45);
        }
      }
      drawParquetJoints(g, s, planks, "rgba(232,232,232,0.95)", "rgba(150,150,150,0.6)");
    }, false);
  }
  return cloneWithRepeat(parquetRoughnessBase, repeatX, repeatY);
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
  opts: { lights: boolean; intensity: number; archOpacity: number; beams?: boolean },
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
    if (opts.beams) {
      // Faint volumetric cone from the head to the artwork line.
      const from = new Vector3(hx, railY - 0.14, hz);
      const to = new Vector3(face.cx + face.ax * off, 1.55, face.cz + face.az * off);
      const dir = to.clone().sub(from);
      const beam = makeLightBeam(dir.length(), 0.8);
      beam.position.copy(from);
      beam.quaternion.setFromUnitVectors(new Vector3(0, -1, 0), dir.normalize());
      group.add(beam);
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
  const trimMat = new MeshStandardMaterial({ color: "#c9b995", roughness: 0.7 });
  // Diffusers read warm cream, not blown white: the reference ceiling
  // sits near lum 164 with brighter diffuser pools inside it.
  const diffuserMat = new MeshBasicMaterial({ color: "#e9dcbf" });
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

// Volumetric-looking light beam for a spot head: a very subtle
// additive cone, brightest at the lamp and fading to nothing at the
// far end, with soft silhouette edges so no hard cone outline shows.
// Origin sits at the lamp (apex) and the cone runs along -Y for
// `length` metres, opening to `radius` at the far end. The caller
// positions it at the fixture, aims -Y at the artwork, and decides
// by quality whether beams exist at all. Depth test stays on, so
// walls and artworks occlude the beam; depth write is off.
export function makeLightBeam(length: number, radius: number): Mesh {
  const len = Math.max(0.1, length);
  const rad = Math.max(0.02, radius);
  const geo = new CylinderGeometry(rad * 0.07, rad, len, 40, 1, true);
  geo.translate(0, -len / 2, 0);
  const mat = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    fog: false,
    uniforms: {
      uColor: { value: new Color(1.0, 0.89, 0.73) },
      uOpacity: { value: 0.07 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorldPos = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float facing = abs(dot(normalize(vNormal), viewDir));
        float edge = pow(facing, 1.6);
        // Cylinder v runs 0 at the far rim to 1 at the lamp: strong
        // near the source, easing to zero where the cone lands.
        float axial = pow(vUv.y, 1.6) * smoothstep(0.0, 0.22, vUv.y);
        // Dust breakup: slow spatial noise so the cone never reads
        // as a solid glass tube, plus a distance fade so beams do
        // not glow across the whole room.
        float dust = 0.82 + 0.18 * sin(vWorldPos.x * 14.0 + vWorldPos.y * 23.0) * sin(vWorldPos.z * 17.0 - vWorldPos.y * 11.0);
        float dist = length(cameraPosition - vWorldPos);
        float distFade = smoothstep(26.0, 9.0, dist) * smoothstep(0.35, 1.4, dist);
        float alpha = uOpacity * edge * (0.12 + 0.88 * axial) * dust * distFade;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
  const beam = new Mesh(geo, mat);
  beam.name = "light-beam";
  beam.renderOrder = 4;
  beam.userData.isLightBeam = true;
  return beam;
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
        for (const tex of [mat.map, mat.bumpMap, mat.roughnessMap]) {
          if (tex && tex !== archBase) tex.dispose();
        }
        mat.dispose();
      }
    }
  });
  group.removeFromParent();
}

export type { Texture };
