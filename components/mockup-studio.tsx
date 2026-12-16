"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FRAME_VARIANTS,
  effectiveFrameConfig,
  encodeFrameConfig,
  resolveFrameSpec,
  type FrameVariant,
} from "@/lib/demo-data";
import LibraryPicker, { type LibraryPickerWork } from "@/components/library-picker";
import { useT } from "@/lib/i18n";

// ---------------------------------------------------------------------------
// Art on Walls (Frameit / Artplacer style, Dec 2026 overhaul)
// ---------------------------------------------------------------------------
// Free placement model: every artwork on the wall is an item with its own
// real size in cm, its own centre position (xCm from the left edge of the
// visible wall, hangCm above the floor) and its own frame value (a built-in
// variant or an encoded custom Frame Studio config). Items are dragged
// directly on the preview (mouse and touch), resized from the corner
// handle, snapped to the wall centre, to eye level (150 cm) and to each
// other with alignment guides, and can be duplicated or removed.
//
// Scale is honest: one px-per-cm for both axes, derived from the visible
// wall width (shown and editable, about 5.6 m of visible wall in the
// default studio room, so eye level and the floor both fit the frame). A 130 x 94 cm work therefore reads at its true size
// against the sofa in the studio rooms, whose furniture is drawn at real
// dimensions (sofa 220 cm wide, back 85 cm high, console 160 x 80 cm).
//
// Scenes: the ten real wall photos stay (they are good), plus four
// procedurally rendered white gallery rooms. The repo has no AI image
// generation (the AI route is text only), so no AI backgrounds are used.
// The studio rooms exist because their geometry is exact: floor line,
// skirting, window light and furniture scale are all known, which a photo
// cannot guarantee.
//
// The preview and the export share one renderer (drawMockup): what you
// see is what downloads, at up to 4K. Selection outlines and guides are
// preview-only overlays, never exported.

export type MockupArtwork = {
  id: string;
  title: string;
  medium: string;
  dimensions: string;
  year: string;
  color: string;
  accent: string;
  imageUrl: string | null;
  exhibitionTitle: string;
  // The frame saved on the artwork (Frame Studio value, built-in or
  // encoded custom config): the wall opens with it.
  frame?: string;
  // True when the work only exists in the library: a saved mockup must
  // not send its id as the saved-work artworkId (that column references
  // exhibition artworks), and the item snapshot below carries the image.
  libraryOnly?: boolean;
};

type Glass = "none" | "clear" | "non-reflective" | "museum";
type Lighting = "warm" | "cool" | "daylight";
type ExportFormat = "png" | "jpeg" | "webp";
type Arrangement = "single" | "diptych" | "triptych" | "grid" | "salon";

/** One artwork hanging on the wall, with everything needed to restore it
 *  after a reload even when the work is library-only or was removed from
 *  its exhibition: title and imageUrl travel inside the saved config. */
export type WallItem = {
  key: string;
  artworkId: string;
  title: string;
  imageUrl: string | null;
  dimensions: string;
  medium: string;
  year: string;
  color: string;
  accent: string;
  libraryOnly: boolean;
  frame: string;
  widthCm: number;
  heightCm: number;
  xCm: number; // centre, cm from the left edge of the visible wall
  hangCm: number; // centre, cm above the floor
};

type MockupConfig = {
  version: 2;
  scene: string;
  items: WallItem[];
  wallWidthCm: number;
  tilt: number;
  lighting: Lighting;
  shadow: boolean;
  shadowStrength: number;
  brightness: number;
  spacing: number;
  resolution: "1080p" | "2k" | "4k";
  format: ExportFormat;
};

const EYE_LEVEL_CM = 150;

const RESOLUTIONS: Record<MockupConfig["resolution"], { w: number; h: number; label: string }> = {
  "1080p": { w: 1920, h: 1080, label: "1080p · 1920 × 1080" },
  "2k": { w: 2560, h: 1440, label: "2K · 2560 × 1440" },
  "4k": { w: 3840, h: 2160, label: "4K · 3840 × 2160" },
};

const ARRANGEMENT_COUNT: Record<Arrangement, number> = {
  single: 1,
  diptych: 2,
  triptych: 3,
  grid: 4,
  salon: 5,
};

const ARRANGEMENT_LABELS: Record<Arrangement, string> = {
  single: "Single",
  diptych: "Diptych",
  triptych: "Triptych",
  grid: "Grid 2 × 2",
  salon: "Salon cluster",
};

// Quick frame profiles, the six a framer reaches for first. The full
// catalogue stays in the select below them.
const QUICK_PROFILES: { variant: FrameVariant; label: string; swatch: string }[] = [
  { variant: "oak", label: "Light oak", swatch: "#c8a06a" },
  { variant: "walnut", label: "Walnut", swatch: "#4a3226" },
  { variant: "black", label: "Black", swatch: "#141414" },
  { variant: "white", label: "White", swatch: "#f5f2eb" },
  { variant: "gold", label: "Gold", swatch: "#b08d3e" },
  { variant: "silver", label: "Silver", swatch: "#c8c8c8" },
];

const MAT_PRESETS: { label: string; color: string }[] = [
  { label: "White", color: "#ffffff" },
  { label: "Cream", color: "#f2ead8" },
  { label: "Black", color: "#1a1a1a" },
];

let itemSeq = 0;
function newKey(): string {
  itemSeq += 1;
  return `item-${Date.now().toString(36)}-${itemSeq}`;
}

/** Parse "130 × 94 cm" (or "130x94") into cm. Null when unreadable. */
export function parseDimensionsCm(dimensions: string): { w: number; h: number } | null {
  const m = (dimensions ?? "").replace(",", ".").match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const w = Math.min(500, Math.max(5, parseFloat(m[1])));
  const h = Math.min(500, Math.max(5, parseFloat(m[2])));
  return { w, h };
}

function shade(hex: string, amt: number): string {
  const n = hex.replace("#", "");
  const num = parseInt(n.length === 3 ? n.split("").map((c) => c + c).join("") : n, 16);
  const r = Math.min(255, Math.max(0, (num >> 16) + amt));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0xff) + amt));
  const b = Math.min(255, Math.max(0, (num & 0xff) + amt));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const n = hex.replace("#", "");
  const full = n.length === 3 ? n.split("").map((c) => c + c).join("") : n;
  const num = parseInt(full, 16);
  return `rgba(${(num >> 16) & 0xff},${(num >> 8) & 0xff},${num & 0xff},${alpha})`;
}

/** Load an artwork image with CORS so the canvas stays exportable. */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image: ${url}`));
    img.src = url;
  });
}

/** Procedural stand-in for artworks without an uploaded image. */
export function drawPlaceholderArt(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  art: { color: string; accent: string },
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = art.color;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = hexToRgba(art.accent, 0.85);
  ctx.beginPath();
  ctx.arc(x + w * 0.62, y + h * 0.42, Math.min(w, h) * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = hexToRgba("#ffffff", 0.28);
  ctx.beginPath();
  ctx.arc(x + w * 0.3, y + h * 0.3, Math.min(w, h) * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = hexToRgba("#000000", 0.25);
  ctx.fillRect(x, y + h * 0.78, w, h * 0.06);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Scenes: ten real wall photos + four exact-scale studio rooms
// ---------------------------------------------------------------------------

export type WallDef = {
  id: string;
  label: string;
  category: string;
  kind: "photo" | "room";
  file?: string;
  wall: string;
  floor: string;
  mood: string;
  // Free-wall anchor: where a new frame hangs by default, so it lands on
  // empty wall instead of on furniture already in the picture.
  posX?: number; // centre across the visible wall, 0-100
  hangCm?: number;
  // Assumed visible wall width for this scene, cm (editable in the UI).
  wallWidthCm: number;
  // Floor line as a fraction of the picture height.
  floorRatio: number;
  room?: {
    furniture: "sofa" | "console" | "bench" | "none";
    wallTone: string;
    floorTone: string;
    lightSide: "left" | "right";
  };
};

const PHOTO_WALL = { kind: "photo" as const, wallWidthCm: 580, floorRatio: 0.72 };

export const MOCKUP_WALLS: WallDef[] = [
  // Studio rooms first: exact scale, white gallery luxury, no colour cast.
  { id: "studio-gallery-sofa", label: "White gallery, sofa", category: "studio", kind: "room", wall: "#f7f5f1", floor: "#d8c3a5", mood: "Studio room · exact scale", posX: 50, hangCm: 150, wallWidthCm: 560, floorRatio: 0.8, room: { furniture: "sofa", wallTone: "#f7f5f1", floorTone: "#d8c3a5", lightSide: "left" } },
  { id: "studio-gallery-console", label: "White gallery, console", category: "studio", kind: "room", wall: "#f8f6f2", floor: "#d8c3a5", mood: "Studio room · exact scale", posX: 50, hangCm: 160, wallWidthCm: 520, floorRatio: 0.8, room: { furniture: "console", wallTone: "#f8f6f2", floorTone: "#d8c3a5", lightSide: "right" } },
  { id: "studio-living-sofa", label: "Warm living room, sofa", category: "studio", kind: "room", wall: "#f3ede3", floor: "#c9a87c", mood: "Studio room · exact scale", posX: 50, hangCm: 150, wallWidthCm: 580, floorRatio: 0.8, room: { furniture: "sofa", wallTone: "#f3ede3", floorTone: "#c9a87c", lightSide: "right" } },
  { id: "studio-gallery-bench", label: "Gallery bench, empty wall", category: "studio", kind: "room", wall: "#faf9f6", floor: "#cfc8bc", mood: "Studio room · exact scale", posX: 50, hangCm: 150, wallWidthCm: 620, floorRatio: 0.8, room: { furniture: "bench", wallTone: "#faf9f6", floorTone: "#cfc8bc", lightSide: "left" } },
  // Real photos (public/mockup-walls/, Unsplash License).
  { id: "living-room-bright", label: "Bright living room", category: "living-room", file: "/mockup-walls/living-room-bright.jpg", wall: "#e8e2d6", floor: "#b08d63", mood: "Living room · real photo", posX: 34, hangCm: 140, ...PHOTO_WALL },
  { id: "living-room-sofa", label: "Sofa and gallery wall", category: "living-room", file: "/mockup-walls/living-room-sofa.jpg", wall: "#e8e2d6", floor: "#b08d63", mood: "Living room · real photo", ...PHOTO_WALL },
  { id: "living-room-modern", label: "Modern living room", category: "living-room", file: "/mockup-walls/living-room-modern.jpg", wall: "#e8e2d6", floor: "#b08d63", mood: "Living room · real photo", ...PHOTO_WALL },
  { id: "dining-room-green", label: "Dining room, green chairs", category: "dining-room", file: "/mockup-walls/dining-room-green.jpg", wall: "#ddd5c6", floor: "#a98a68", mood: "Dining room · real photo", ...PHOTO_WALL },
  { id: "dining-room-loft", label: "Loft dining room", category: "dining-room", file: "/mockup-walls/dining-room-loft.jpg", wall: "#ddd5c6", floor: "#a98a68", mood: "Dining room · real photo", ...PHOTO_WALL },
  { id: "gallery-red", label: "Red gallery wall", category: "gallery", file: "/mockup-walls/gallery-red.jpg", wall: "#eceae4", floor: "#b5ada0", mood: "Gallery · real photo", ...PHOTO_WALL },
  { id: "gallery-teal", label: "Teal gallery wall", category: "gallery", file: "/mockup-walls/gallery-teal.jpg", wall: "#eceae4", floor: "#b5ada0", mood: "Gallery · real photo", ...PHOTO_WALL },
  { id: "gallery-white", label: "White gallery wall", category: "gallery", file: "/mockup-walls/gallery-white.jpg", wall: "#f4f2ee", floor: "#a9a49b", mood: "Gallery · real photo", ...PHOTO_WALL },
  { id: "bedroom-white", label: "Bright bedroom", category: "bedroom", file: "/mockup-walls/bedroom-white.jpg", wall: "#ddd5c6", floor: "#a98a68", mood: "Bedroom · real photo", ...PHOTO_WALL },
  { id: "office-glass", label: "Glass office", category: "office", file: "/mockup-walls/office-glass.jpg", wall: "#e3e6e2", floor: "#9a938a", mood: "Office · real photo", ...PHOTO_WALL },
];

export const WALL_CATEGORIES: { id: string; label: string }[] = [
  { id: "all", label: "All walls" },
  { id: "studio", label: "Studio rooms" },
  { id: "living-room", label: "Living room" },
  { id: "dining-room", label: "Dining room" },
  { id: "gallery", label: "Gallery" },
  { id: "bedroom", label: "Bedroom" },
  { id: "office", label: "Office" },
];

/** Deterministic PRNG (mulberry32) so procedural grain never shimmers between redraws. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFromString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export type FrameSpecLike = (typeof FRAME_VARIANTS)[FrameVariant];

/**
 * Clip one bar of a ring to its 45° mitred shape (local coords: outer edge
 * y = 0, inner edge y = w). Real frames are mitred, not butt-jointed: the
 * moulding, grain and photo are cut on the diagonal at each corner, so the
 * four bars meet on a clean diagonal seam instead of a hard step.
 */
function clipMitredBar(ctx: CanvasRenderingContext2D, len: number, w: number) {
  ctx.beginPath();
  if (len > 2 * w) {
    ctx.moveTo(0, 0);
    ctx.lineTo(len, 0);
    ctx.lineTo(len - w, w);
    ctx.lineTo(w, w);
    ctx.closePath();
  } else {
    ctx.rect(0, 0, len, w);
  }
  ctx.clip();
}

/**
 * Paint the four bars of a rectangular ring, one side at a time, in local
 * coordinates: x runs along the bar (0..len), y runs across it (0..w),
 * with the OUTER edge at y = 0 and the inner edge at y = w. The strip
 * photo's outer edge is at the top of the image, so it lands on y = 0 on
 * every side — exactly like the 3D FramePhotoSkin mapping (the mesh is
 * turned, the UVs travel with it).
 */
export function paintRingSides(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w: number,
  fn: (ctx: CanvasRenderingContext2D, len: number, w: number, side: number) => void,
) {
  if (w <= 0) return;
  const horiz = x1 - x0;
  const vert = y1 - y0;
  // Top — outer edge up.
  ctx.save();
  ctx.translate(x0, y0);
  clipMitredBar(ctx, horiz, w);
  fn(ctx, horiz, w, 0);
  ctx.restore();
  // Bottom — turned 180°, outer edge down.
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(Math.PI);
  clipMitredBar(ctx, horiz, w);
  fn(ctx, horiz, w, 1);
  ctx.restore();
  // Left — turned -90°, outer edge left.
  ctx.save();
  ctx.translate(x0, y1);
  ctx.rotate(-Math.PI / 2);
  clipMitredBar(ctx, vert, w);
  fn(ctx, vert, w, 2);
  ctx.restore();
  // Right — turned +90°, outer edge right.
  ctx.save();
  ctx.translate(x1, y0);
  ctx.rotate(Math.PI / 2);
  clipMitredBar(ctx, vert, w);
  fn(ctx, vert, w, 3);
  ctx.restore();
}

/** Tile the real moulding photo along one bar (local coords). One tile covers `w` across the bar and `w * stripW/stripH` along it, so the carving is never stretched — the same rule as the 3D skin. */
export function paintPhotoBar(ctx: CanvasRenderingContext2D, photo: HTMLImageElement, len: number, w: number) {
  const tileW = Math.max(4, w * (photo.naturalWidth / Math.max(1, photo.naturalHeight)));
  for (let x = 0; x < len; x += tileW) {
    const dw = Math.min(tileW, len - x);
    const sw = (dw / tileW) * photo.naturalWidth;
    ctx.drawImage(photo, 0, 0, sw, photo.naturalHeight, x, 0, dw, w);
  }
}

/** Wood grain: long wavy streaks along the bar, darker and lighter than the base. */
function paintWoodGrain(
  ctx: CanvasRenderingContext2D,
  base: string,
  len: number,
  w: number,
  rng: () => number,
  strength: number,
) {
  const streaks = Math.max(6, Math.round(w * (0.45 + strength) * 1.1));
  for (let i = 0; i < streaks; i++) {
    const y0 = rng() * w;
    const dark = rng() > 0.45;
    const amt = 45 + rng() * 45;
    ctx.strokeStyle = dark
      ? hexToRgba(shade(base, -amt), 0.1 + rng() * 0.16 * strength)
      : hexToRgba(shade(base, amt), 0.08 + rng() * 0.12 * strength);
    ctx.lineWidth = 0.6 + rng() * 1.4;
    const phase = rng() * Math.PI * 2;
    const amp = 0.4 + rng() * 1.6;
    const freq = 1 + rng() * 2;
    ctx.beginPath();
    ctx.moveTo(0, y0);
    const steps = 10;
    for (let s = 1; s <= steps; s++) {
      ctx.lineTo((s / steps) * len, y0 + Math.sin((s / steps) * Math.PI * freq + phase) * amp);
    }
    ctx.stroke();
  }
  // Knots on strong grain (walnut, mahogany).
  if (strength > 0.6) {
    const knots = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < knots; k++) {
      const kx = rng() * len;
      const ky = w * (0.25 + rng() * 0.5);
      for (let r = 5; r > 0; r--) {
        ctx.strokeStyle = hexToRgba(shade(base, -70), 0.09);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(kx, ky, r * 2.2, r * 0.9, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
}

/** Brushed metal: fine horizontal lines plus a soft anisotropic sheen band. */
function paintBrushedMetal(ctx: CanvasRenderingContext2D, len: number, w: number, rng: () => number) {
  const lines = Math.max(8, Math.round(w * 2.2));
  for (let i = 0; i < lines; i++) {
    const y = rng() * w;
    ctx.strokeStyle =
      rng() > 0.5 ? `rgba(255,255,255,${0.04 + rng() * 0.08})` : `rgba(0,0,0,${0.03 + rng() * 0.07})`;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(len, y + (rng() - 0.5) * 1.5);
    ctx.stroke();
  }
  const g = ctx.createLinearGradient(0, 0, 0, w);
  g.addColorStop(0, "rgba(255,255,255,0.10)");
  g.addColorStop(0.35, "rgba(255,255,255,0.02)");
  g.addColorStop(0.62, "rgba(255,255,255,0.13)");
  g.addColorStop(1, "rgba(0,0,0,0.10)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, len, w);
}

/** Carved gold: a brushed gold base with repeated raised scroll bumps (dark recess + bright crescent). */
function paintGoldCarved(ctx: CanvasRenderingContext2D, len: number, w: number, rng: () => number) {
  paintBrushedMetal(ctx, len, w, rng);
  const step = Math.max(10, w * 1.5);
  for (let x = step / 2; x < len; x += step) {
    const cx = x;
    const cy = w / 2;
    const r = w * 0.3;
    const rg = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
    rg.addColorStop(0, "rgba(0,0,0,0.42)");
    rg.addColorStop(0.7, "rgba(0,0,0,0.18)");
    rg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,240,200,0.55)";
    ctx.lineWidth = Math.max(1, w * 0.06);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, Math.PI * 0.9, Math.PI * 1.9);
    ctx.stroke();
    ctx.strokeStyle = "rgba(60,40,0,0.5)";
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, Math.PI * -0.1, Math.PI * 0.9);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,235,180,0.7)";
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** High-gloss lacquer: a bright band near the outer edge, dark at the inner edge. */
function paintGloss(ctx: CanvasRenderingContext2D, len: number, w: number) {
  const g = ctx.createLinearGradient(0, 0, 0, w);
  g.addColorStop(0, "rgba(255,255,255,0.34)");
  g.addColorStop(0.18, "rgba(255,255,255,0.10)");
  g.addColorStop(0.5, "rgba(0,0,0,0.06)");
  g.addColorStop(1, "rgba(0,0,0,0.28)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, len, w);
}

/** Relative luminance of a hex colour (0 = black, 1 = white). */
function luminance(hex: string): number {
  const n = hex.replace("#", "");
  const full = n.length === 3 ? n.split("").map((c) => c + c).join("") : n;
  const num = parseInt(full, 16);
  return (0.299 * ((num >> 16) & 0xff) + 0.587 * ((num >> 8) & 0xff) + 0.114 * (num & 0xff)) / 255;
}

/**
 * Matte finish: barely-there centre light, darker edges. The shading
 * scales with how dark the base is — a flat white frame is nearly
 * uniform (a strong gradient would turn it into a glossy tube), while a
 * black frame keeps its definition.
 */
function paintMatte(ctx: CanvasRenderingContext2D, base: string, len: number, w: number) {
  const k = 0.35 + 0.65 * (1 - luminance(base));
  const g = ctx.createLinearGradient(0, 0, 0, w);
  g.addColorStop(0, `rgba(0,0,0,${0.16 * k})`);
  g.addColorStop(0.5, `rgba(255,255,255,${0.05 * k})`);
  g.addColorStop(1, `rgba(0,0,0,${0.2 * k})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, len, w);
}

/** Procedural bar finish for frames without a photo, from `spec.texture`. */
export function paintProceduralBar(
  ctx: CanvasRenderingContext2D,
  spec: FrameSpecLike,
  len: number,
  w: number,
  side: number,
) {
  const rng = mulberry32(seedFromString(`${spec.label}|${side}`));
  ctx.fillStyle = spec.color;
  ctx.fillRect(0, 0, len, w);
  switch (spec.texture) {
    case "wood":
    case "oak":
    case "walnut":
    case "mahogany":
      paintWoodGrain(ctx, spec.color, len, w, rng, spec.grain ?? 0.5);
      break;
    case "gold-brushed":
    case "silver-brushed":
    case "aluminium-brushed":
      paintBrushedMetal(ctx, len, w, rng);
      break;
    case "gold-carved":
      paintGoldCarved(ctx, len, w, rng);
      break;
    case "black-gloss":
    case "yellow-gloss":
      paintGloss(ctx, len, w);
      break;
    case "black-matte":
      paintMatte(ctx, spec.color, len, w);
      break;
    default:
      paintMatte(ctx, spec.color, len, w);
      break;
  }
}

/**
 * Relief of the moulding profile, as light and shadow across the bar
 * (local coords, outer edge y = 0). Works over a photo skin and over a
 * procedural finish alike.
 */
export function paintProfile(ctx: CanvasRenderingContext2D, profile: FrameSpecLike["profile"], len: number, w: number) {
  const g = ctx.createLinearGradient(0, 0, 0, w);
  switch (profile ?? "flat") {
    case "stepped": {
      // Three steps down toward the artwork: a shadowed riser and a lit
      // tread at each boundary.
      const n = 3;
      for (let i = 1; i < n; i++) {
        const y = (i / n) * w;
        const t = Math.max(1, w * 0.045);
        ctx.fillStyle = "rgba(0,0,0,0.30)";
        ctx.fillRect(0, y, len, t);
        ctx.fillStyle = "rgba(255,255,255,0.30)";
        ctx.fillRect(0, y - t, len, t);
      }
      g.addColorStop(0, "rgba(255,255,255,0.06)");
      g.addColorStop(1, "rgba(0,0,0,0.10)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, len, w);
      break;
    }
    case "rounded": {
      // Convex: light crown in the middle, dark at both edges.
      g.addColorStop(0, "rgba(0,0,0,0.26)");
      g.addColorStop(0.45, "rgba(255,255,255,0.16)");
      g.addColorStop(0.75, "rgba(255,255,255,0.05)");
      g.addColorStop(1, "rgba(0,0,0,0.30)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, len, w);
      break;
    }
    case "bevelled": {
      // 45° chamfer, lit from the outside.
      g.addColorStop(0, "rgba(255,255,255,0.30)");
      g.addColorStop(0.55, "rgba(255,255,255,0.02)");
      g.addColorStop(1, "rgba(0,0,0,0.30)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, len, w);
      break;
    }
    case "scooped": {
      // Concave: a dark channel in the middle, lit edges.
      g.addColorStop(0, "rgba(255,255,255,0.22)");
      g.addColorStop(0.3, "rgba(0,0,0,0.04)");
      g.addColorStop(0.5, "rgba(0,0,0,0.38)");
      g.addColorStop(0.7, "rgba(0,0,0,0.04)");
      g.addColorStop(1, "rgba(255,255,255,0.22)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, len, w);
      break;
    }
    default: {
      // Flat: just edge definition.
      ctx.fillStyle = "rgba(255,255,255,0.14)";
      ctx.fillRect(0, 0, len, Math.max(1, w * 0.05));
      ctx.fillStyle = "rgba(0,0,0,0.28)";
      ctx.fillRect(0, w - Math.max(1, w * 0.05), len, Math.max(1, w * 0.05));
      break;
    }
  }
}

/** Beaded inner edge: a row of small shaded beads (not for photo frames — the photo carries them). */
export function paintBeads(ctx: CanvasRenderingContext2D, spec: FrameSpecLike, len: number, w: number) {
  const r = Math.max(1, w * 0.14);
  const spacing = Math.max(4, w * 0.46);
  const cy = w - w * 0.16;
  for (let x = spacing / 2; x < len; x += spacing) {
    const g = ctx.createRadialGradient(x - r * 0.35, cy - r * 0.35, r * 0.1, x, cy, r);
    g.addColorStop(0, "rgba(255,246,220,0.95)");
    g.addColorStop(0.55, spec.color);
    g.addColorStop(1, "rgba(0,0,0,0.55)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** One carved rosette: recess shadow, six petals, bright centre, highlight crescent. */
function paintRosette(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, base: string) {
  ctx.fillStyle = "rgba(0,0,0,0.30)";
  ctx.beginPath();
  ctx.arc(x + 1, y + 1, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = shade(base, 45);
  for (let p = 0; p < 6; p++) {
    const a = (p / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * R * 0.55, y + Math.sin(a) * R * 0.55, R * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = shade(base, 80);
  ctx.beginPath();
  ctx.arc(x, y, R * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath();
  ctx.arc(x, y, R * 0.14, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,240,200,0.5)";
  ctx.lineWidth = Math.max(1, R * 0.1);
  ctx.beginPath();
  ctx.arc(x, y, R * 0.85, Math.PI * 0.9, Math.PI * 1.8);
  ctx.stroke();
}

/** One carved scroll: a dark curl with a bright inner line. */
function paintScroll(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, base: string) {
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = Math.max(1, R * 0.16);
  ctx.beginPath();
  ctx.arc(x, y, R * 0.7, Math.PI * 0.2, Math.PI * 1.9);
  ctx.stroke();
  ctx.strokeStyle = shade(base, 60);
  ctx.lineWidth = Math.max(1, R * 0.12);
  ctx.beginPath();
  ctx.arc(x, y, R * 0.7, Math.PI * 0.25, Math.PI * 1.85);
  ctx.stroke();
  ctx.fillStyle = shade(base, 80);
  ctx.beginPath();
  ctx.arc(x + R * 0.45, y - R * 0.35, R * 0.18, 0, Math.PI * 2);
  ctx.fill();
}

/** Repeated ornaments along the bar centre (not for photo frames — the photo carries them). */
export function paintOrnaments(
  ctx: CanvasRenderingContext2D,
  spec: FrameSpecLike,
  len: number,
  w: number,
  pxPerCm: number,
) {
  const spacingPx = Math.max(12, (spec.ornamentSpacing ?? 0.16) * 100 * pxPerCm);
  const cy = w / 2;
  const R = Math.max(3, w * 0.3);
  let i = 0;
  for (let x = spacingPx / 2; x < len; x += spacingPx, i++) {
    if (spec.ornament === "carved" && i % 2 === 1) paintScroll(ctx, x, cy, R, spec.color);
    else paintRosette(ctx, x, cy, R, spec.color);
  }
}

/** One side of a passe-partout: base colour, material feel, and the frame's shadow at its outer edge. */
export function paintMatSide(
  ctx: CanvasRenderingContext2D,
  matColor: string,
  matTexture: "velvet" | "paper" | "yellow" | undefined,
  len: number,
  w: number,
  side: number,
) {
  ctx.fillStyle = matColor;
  ctx.fillRect(0, 0, len, w);
  const rng = mulberry32(seedFromString(`mat|${matColor}|${side}`));
  if (matTexture === "velvet") {
    // Velvet: soft diagonal sheen and fine nap.
    const g = ctx.createLinearGradient(0, 0, len, w);
    g.addColorStop(0, "rgba(255,255,255,0.05)");
    g.addColorStop(0.5, "rgba(0,0,0,0.02)");
    g.addColorStop(1, "rgba(0,0,0,0.08)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, len, w);
    const n = Math.round((len * w) / 500);
    for (let i = 0; i < n; i++) {
      ctx.strokeStyle = rng() > 0.5 ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.05)";
      ctx.lineWidth = 0.7;
      const x = rng() * len;
      const y = rng() * w;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rng() - 0.5) * 4, y + (rng() - 0.5) * 4);
      ctx.stroke();
    }
  } else if (matTexture === "yellow") {
    paintGloss(ctx, len, w);
  } else {
    // Paper: faint fibres and a slight vertical tone.
    const n = Math.round((len * w) / 260);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = rng() > 0.5 ? "rgba(0,0,0,0.05)" : "rgba(255,255,255,0.05)";
      ctx.fillRect(rng() * len, rng() * w, 1.5, 1);
    }
    const g = ctx.createLinearGradient(0, 0, 0, w);
    g.addColorStop(0, "rgba(255,255,255,0.05)");
    g.addColorStop(1, "rgba(0,0,0,0.05)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, len, w);
  }
  // The frame's soft shadow on the mat, at the outer edge (y = 0).
  const sh = ctx.createLinearGradient(0, 0, 0, Math.max(2, w * 0.45));
  sh.addColorStop(0, "rgba(0,0,0,0.18)");
  sh.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = sh;
  ctx.fillRect(0, 0, len, Math.max(2, w * 0.45));
}

/** One side of a thin gold trim ring: metal base with a bright centre line and dark edges. */
export function paintTrimSide(ctx: CanvasRenderingContext2D, trimColor: string, len: number, w: number) {
  ctx.fillStyle = trimColor;
  ctx.fillRect(0, 0, len, w);
  const g = ctx.createLinearGradient(0, 0, 0, w);
  g.addColorStop(0, "rgba(0,0,0,0.45)");
  g.addColorStop(0.5, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(0,0,0,0.45)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, len, w);
}

/**
 * Outer shadow: darkest at the given rect's edges, fading outward over
 * `depthPx` — the shadow a floated work casts on its tray.
 */
export function drawOuterShadow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  depthPx: number,
  strength: number,
) {
  const d = Math.max(3, depthPx);
  let g = ctx.createLinearGradient(0, y - d, 0, y);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(x - d, y - d, w + 2 * d, d);
  g = ctx.createLinearGradient(0, y + h, 0, y + h + d);
  g.addColorStop(0, `rgba(0,0,0,${strength})`);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x - d, y + h, w + 2 * d, d);
  g = ctx.createLinearGradient(x - d, 0, x, 0);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(x - d, y, d, h);
  g = ctx.createLinearGradient(x + w, 0, x + w + d, 0);
  g.addColorStop(0, `rgba(0,0,0,${strength})`);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x + w, y, d, h);
}

/**
 * Inner shadow: darkest at the given rect's edges, fading inward over
 * `depthPx` — the tray walls shading the tray floor, or a mat opening
 * shading the artwork just inside it.
 */
export function drawInnerShadow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  depthPx: number,
  strength: number,
) {
  const d = Math.max(2, depthPx);
  let g = ctx.createLinearGradient(0, y, 0, y + d);
  g.addColorStop(0, `rgba(0,0,0,${strength})`);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, d);
  g = ctx.createLinearGradient(0, y + h - d, 0, y + h);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(x, y + h - d, w, d);
  g = ctx.createLinearGradient(x, 0, x + d, 0);
  g.addColorStop(0, `rgba(0,0,0,${strength})`);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x, y, d, h);
  g = ctx.createLinearGradient(x + w - d, 0, x + w, 0);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(x + w - d, y, d, h);
}


// ---------------------------------------------------------------------------
// Geometry: one honest scale for both axes
// ---------------------------------------------------------------------------

export type SceneGeometry = { floorY: number; pxPerCm: number; wallWidthCm: number };

export function sceneGeometry(W: number, H: number, cfg: MockupConfig, wall: WallDef): SceneGeometry {
  return { floorY: H * wall.floorRatio, pxPerCm: W / Math.max(150, cfg.wallWidthCm), wallWidthCm: cfg.wallWidthCm };
}

/** Outer size of a framed item in cm (artwork + mat + frame on each side). */
export function itemOuterCm(item: WallItem): { w: number; h: number } {
  const spec = resolveFrameSpec(item.frame);
  const extra = (spec.width * 100 + (spec.mat ? spec.mat.width * 100 : 0) + spec.floatGap * 100) * 2;
  return { w: item.widthCm + extra, h: item.heightCm + extra };
}

/** Item rectangle in canvas px (outer frame edges), for hit testing. */
export function itemRectPx(item: WallItem, geo: SceneGeometry) {
  const outer = itemOuterCm(item);
  const cx = item.xCm * geo.pxPerCm;
  const cy = geo.floorY - item.hangCm * geo.pxPerCm;
  const w = outer.w * geo.pxPerCm;
  const h = outer.h * geo.pxPerCm;
  return { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
}

// ---------------------------------------------------------------------------
// Procedural studio rooms: white gallery luxury, exact furniture scale
// ---------------------------------------------------------------------------

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Draw a studio room. All furniture is sized in real cm through pxPerCm:
 * sofa 220 wide, back top 85 cm, seat 45 cm; console 160 x 80; bench
 * 180 x 45. The wall is a soft white with a window-light gradient, a
 * skirting board, and a perspective oak floor, so a framed work reads at
 * true scale against objects whose size the eye knows.
 */
export function drawRoomScene(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  wall: WallDef,
  geo: SceneGeometry,
) {
  const room = wall.room ?? { furniture: "sofa" as const, wallTone: "#f7f5f1", floorTone: "#d8c3a5", lightSide: "left" as const };
  const { floorY, pxPerCm } = geo;
  const cm = (v: number) => v * pxPerCm;
  const yAt = (hangCm: number) => floorY - cm(hangCm);

  // Wall: soft vertical falloff, slightly darker at the ceiling line.
  const wallGrad = ctx.createLinearGradient(0, 0, 0, floorY);
  wallGrad.addColorStop(0, shade(room.wallTone, -14));
  wallGrad.addColorStop(0.25, room.wallTone);
  wallGrad.addColorStop(1, shade(room.wallTone, -8));
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, floorY);

  // Window light: a broad diagonal wash from one side, plus a brighter
  // parallelogram where the window light lands on the wall.
  const lightX = room.lightSide === "left" ? 0 : W;
  const lightGrad = ctx.createLinearGradient(lightX, 0, W - lightX, floorY);
  lightGrad.addColorStop(0, "rgba(255,252,240,0.35)");
  lightGrad.addColorStop(0.45, "rgba(255,252,240,0.08)");
  lightGrad.addColorStop(1, "rgba(60,50,40,0.06)");
  ctx.fillStyle = lightGrad;
  ctx.fillRect(0, 0, W, floorY);
  ctx.save();
  ctx.globalAlpha = 0.1;
  ctx.fillStyle = "#fffdf4";
  ctx.beginPath();
  const lx = room.lightSide === "left" ? W * 0.04 : W * 0.62;
  ctx.moveTo(lx, floorY * 0.06);
  ctx.lineTo(lx + W * 0.3, floorY * 0.06);
  ctx.lineTo(lx + W * 0.38, floorY * 0.92);
  ctx.lineTo(lx + W * 0.08, floorY * 0.92);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Floor: perspective oak planks running away from the viewer.
  const floorGrad = ctx.createLinearGradient(0, floorY, 0, H);
  floorGrad.addColorStop(0, shade(room.floorTone, -18));
  floorGrad.addColorStop(1, shade(room.floorTone, 16));
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorY, W, H - floorY);
  ctx.strokeStyle = "rgba(90,65,40,0.18)";
  ctx.lineWidth = Math.max(1, W / 1400);
  const plankCm = 18;
  for (let xCm = -geo.wallWidthCm; xCm <= geo.wallWidthCm * 2; xCm += plankCm) {
    const xTop = cm(xCm);
    const xBottom = W / 2 + (xTop - W / 2) * 1.9;
    ctx.beginPath();
    ctx.moveTo(xTop, floorY);
    ctx.lineTo(xBottom, H);
    ctx.stroke();
  }
  for (let r = 1; r <= 4; r++) {
    const y = floorY + (H - floorY) * Math.pow(r / 4, 1.7);
    ctx.strokeStyle = "rgba(90,65,40,0.12)";
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  // Light pool on the floor from the window side.
  const pool = ctx.createRadialGradient(
    room.lightSide === "left" ? W * 0.25 : W * 0.75,
    floorY + (H - floorY) * 0.4,
    10,
    room.lightSide === "left" ? W * 0.25 : W * 0.75,
    floorY + (H - floorY) * 0.4,
    W * 0.42,
  );
  pool.addColorStop(0, "rgba(255,250,235,0.22)");
  pool.addColorStop(1, "rgba(255,250,235,0)");
  ctx.fillStyle = pool;
  ctx.fillRect(0, floorY, W, H - floorY);

  // Skirting board, 10 cm, with its shadow line on the floor.
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(0, yAt(10), W, cm(10));
  ctx.fillStyle = "rgba(0,0,0,0.14)";
  ctx.fillRect(0, yAt(10), W, Math.max(1, cm(0.6)));
  ctx.fillStyle = "rgba(0,0,0,0.2)";
  ctx.fillRect(0, floorY, W, Math.max(2, cm(1.2)));

  // Rug under the furniture, in perspective.
  const rugW = cm(300);
  const rugTopY = floorY + (H - floorY) * 0.18;
  ctx.fillStyle = "rgba(240,236,228,0.85)";
  ctx.beginPath();
  ctx.moveTo(W / 2 - rugW / 2, rugTopY);
  ctx.lineTo(W / 2 + rugW / 2, rugTopY);
  ctx.lineTo(W / 2 + rugW * 0.62, H * 0.985);
  ctx.lineTo(W / 2 - rugW * 0.62, H * 0.985);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(150,135,110,0.35)";
  ctx.lineWidth = Math.max(1, cm(0.8));
  ctx.stroke();

  const centreX = W / 2;
  const softShadow = (x: number, w: number, strength = 0.22) => {
    const g = ctx.createRadialGradient(x, floorY + cm(6), 4, x, floorY + cm(6), w * 0.62);
    g.addColorStop(0, `rgba(40,30,20,${strength})`);
    g.addColorStop(1, "rgba(40,30,20,0)");
    ctx.save();
    ctx.translate(x, floorY + cm(6));
    ctx.scale(1, 0.16);
    ctx.translate(-x, -(floorY + cm(6)));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, floorY + cm(6), w * 0.62, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  if (room.furniture === "sofa") {
    // Sofa: 220 cm wide, back top at 85 cm, seat at 45 cm, arms 62 cm.
    const sofaW = cm(220);
    const x0 = centreX - sofaW / 2;
    softShadow(centreX, sofaW);
    const fabric = "#e9e2d4";
    const fabricDark = shade(fabric, -22);
    // Back.
    ctx.fillStyle = fabricDark;
    roundRect(ctx, x0 + cm(8), yAt(85), sofaW - cm(16), cm(48), cm(7));
    ctx.fill();
    // Back cushions.
    for (let i = 0; i < 3; i++) {
      const cw = (sofaW - cm(36)) / 3;
      ctx.fillStyle = shade(fabric, -8 - i * 3);
      roundRect(ctx, x0 + cm(18) + i * cw + cm(1.5), yAt(82), cw - cm(3), cm(36), cm(6));
      ctx.fill();
      ctx.strokeStyle = "rgba(120,105,85,0.25)";
      ctx.lineWidth = Math.max(1, cm(0.5));
      ctx.stroke();
    }
    // Seat base and cushions.
    ctx.fillStyle = fabric;
    roundRect(ctx, x0 + cm(10), yAt(48), sofaW - cm(20), cm(34), cm(5));
    ctx.fill();
    for (let i = 0; i < 3; i++) {
      const cw = (sofaW - cm(36)) / 3;
      ctx.fillStyle = shade(fabric, 8);
      roundRect(ctx, x0 + cm(18) + i * cw + cm(1.5), yAt(47), cw - cm(3), cm(13), cm(4));
      ctx.fill();
      ctx.strokeStyle = "rgba(120,105,85,0.22)";
      ctx.stroke();
    }
    // Arms.
    for (const side of [0, 1]) {
      const ax = side === 0 ? x0 : x0 + sofaW - cm(20);
      ctx.fillStyle = shade(fabric, -14);
      roundRect(ctx, ax, yAt(62), cm(20), cm(50), cm(7));
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.35)";
      roundRect(ctx, ax + cm(2), yAt(62), cm(16), cm(5), cm(2.5));
      ctx.fill();
    }
    // One cushion in a quiet warm tone for life, no colour story.
    ctx.fillStyle = "#cdbb9c";
    roundRect(ctx, x0 + cm(34), yAt(66), cm(34), cm(30), cm(5));
    ctx.fill();
    ctx.strokeStyle = "rgba(120,100,70,0.3)";
    ctx.stroke();
    // Legs.
    ctx.fillStyle = "#6b543c";
    for (const lx2 of [x0 + cm(14), x0 + sofaW - cm(18)]) ctx.fillRect(lx2, yAt(12), cm(4), cm(12));
  } else if (room.furniture === "console") {
    // Console: 160 cm wide, top at 80 cm, slim legs, a vase and books.
    const conW = cm(160);
    const x0 = centreX - conW / 2;
    softShadow(centreX, conW, 0.18);
    ctx.fillStyle = "#8a6a4a";
    ctx.fillRect(x0, yAt(80), conW, cm(4));
    ctx.fillStyle = shade("#8a6a4a", -30);
    ctx.fillRect(x0, yAt(76), conW, cm(1.2));
    ctx.fillStyle = "#5d4630";
    for (const lx2 of [x0 + cm(5), x0 + conW - cm(8)]) ctx.fillRect(lx2, yAt(76), cm(3), cm(76));
    ctx.fillRect(x0 + cm(5), yAt(14), conW - cm(10), cm(2.5));
    // Vase with stems, left of centre.
    const vx = centreX - cm(46);
    ctx.fillStyle = "#e6ded0";
    ctx.beginPath();
    ctx.moveTo(vx - cm(6), yAt(80));
    ctx.quadraticCurveTo(vx - cm(8), yAt(96), vx - cm(3), yAt(104));
    ctx.lineTo(vx + cm(3), yAt(104));
    ctx.quadraticCurveTo(vx + cm(8), yAt(96), vx + cm(6), yAt(80));
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(110,95,70,0.55)";
    ctx.lineWidth = Math.max(1, cm(0.7));
    for (const dx of [-9, -4, 0, 5, 10]) {
      ctx.beginPath();
      ctx.moveTo(vx, yAt(103));
      ctx.quadraticCurveTo(vx + cm(dx * 0.6), yAt(112), vx + cm(dx), yAt(118));
      ctx.stroke();
      ctx.fillStyle = "rgba(190,170,135,0.8)";
      ctx.beginPath();
      ctx.ellipse(vx + cm(dx), yAt(120), cm(2.2), cm(4.5), dx * 0.03, 0, Math.PI * 2);
      ctx.fill();
    }
    // Stack of art books, right of centre.
    const bx = centreX + cm(30);
    const bookTones = ["#3c3a38", "#e8e2d4", "#9a7d5c"];
    bookTones.forEach((tone, i) => {
      ctx.fillStyle = tone;
      ctx.fillRect(bx + cm(i * 1.2), yAt(80 + (i + 1) * 3.4), cm(34 - i * 3), cm(3.4));
    });
  } else if (room.furniture === "bench") {
    // Gallery bench: 180 cm wide, seat at 45 cm, oak top, white plinth legs.
    const benchW = cm(180);
    const x0 = centreX - benchW / 2;
    softShadow(centreX, benchW, 0.16);
    ctx.fillStyle = "#b98f5f";
    roundRect(ctx, x0, yAt(45), benchW, cm(7), cm(2));
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(x0, yAt(45), benchW, cm(1.4));
    ctx.fillStyle = "#f2efe8";
    ctx.fillRect(x0 + cm(12), yAt(38), cm(10), cm(38));
    ctx.fillRect(x0 + benchW - cm(22), yAt(38), cm(10), cm(38));
    ctx.fillStyle = "rgba(0,0,0,0.1)";
    ctx.fillRect(x0 + cm(12), yAt(38), cm(10), cm(2));
    ctx.fillRect(x0 + benchW - cm(22), yAt(38), cm(10), cm(2));
  }
}

// ---------------------------------------------------------------------------
// Framed artwork: the same painter for preview, export and thumbnails
// ---------------------------------------------------------------------------

type FramedOpts = {
  shadow: boolean;
  shadowStrength: number; // 0-100
  tilt: number; // degrees
};

function drawFramedArtwork(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  item: WallItem,
  cx: number,
  cy: number,
  pxPerCm: number,
  framePhoto: HTMLImageElement | null,
  opts: FramedOpts,
) {
  const spec = resolveFrameSpec(item.frame);
  const wPx = item.widthCm * pxPerCm;
  const hPx = item.heightCm * pxPerCm;
  const fw = spec.width > 0 ? Math.max(2, spec.width * 100 * pxPerCm) : 0;
  const matW = spec.mat ? Math.max(2, spec.mat.width * 100 * pxPerCm) : 0;
  const matColor = spec.mat?.color ?? "#f2ead8";
  const floatGapPx = spec.floatGap > 0 ? spec.floatGap * 100 * pxPerCm : 0;
  const innerW = wPx + (floatGapPx + matW) * 2;
  const innerH = hPx + (floatGapPx + matW) * 2;
  const totalW = innerW + fw * 2;
  const totalH = innerH + fw * 2;
  const trim = spec.trim;

  ctx.save();
  ctx.translate(cx, cy);
  if (opts.tilt !== 0) {
    const shear = Math.tan((opts.tilt * Math.PI) / 180) * 0.35;
    ctx.transform(1, 0, shear, 1, 0, 0);
  }

  // Drop shadow: soft, offset down and to the side away from the light,
  // plus a tight contact shadow so the frame sits on the wall.
  if (opts.shadow) {
    const a = 0.34 * (opts.shadowStrength / 100);
    ctx.save();
    ctx.filter = `blur(${Math.max(3, pxPerCm * 2.2)}px)`;
    ctx.fillStyle = `rgba(30,24,18,${a})`;
    ctx.fillRect(-totalW / 2 + pxPerCm * 1.1, -totalH / 2 + pxPerCm * 1.7, totalW, totalH);
    ctx.restore();
    ctx.save();
    ctx.filter = `blur(${Math.max(1, pxPerCm * 0.5)}px)`;
    ctx.fillStyle = `rgba(30,24,18,${a * 0.8})`;
    ctx.fillRect(-totalW / 2 + pxPerCm * 0.25, -totalH / 2 + pxPerCm * 0.45, totalW, totalH);
    ctx.restore();
  }

  if (spec.trayColor) {
    ctx.fillStyle = spec.trayColor;
    ctx.fillRect(-totalW / 2, -totalH / 2, totalW, totalH);
  }
  if (fw > 0) {
    const hasPhoto = !!framePhoto && !!spec.photo;
    ctx.save();
    if (spec.texture === "acrylic") ctx.globalAlpha = spec.opacity ?? 0.4;
    paintRingSides(ctx, -totalW / 2, -totalH / 2, totalW / 2, totalH / 2, fw, (c, len, w, side) => {
      if (hasPhoto && framePhoto) paintPhotoBar(c, framePhoto, len, w);
      else paintProceduralBar(c, spec, len, w, side);
      paintProfile(c, spec.profile, len, w);
      if (spec.bead && !spec.photo) paintBeads(c, spec, len, w);
      if (spec.ornament && spec.ornament !== "none" && !spec.photo) {
        paintOrnaments(c, spec, len, w, pxPerCm);
      }
    });
    ctx.restore();
    // Inner bevel: the lip where the moulding turns toward the artwork
    // catches light on the top and left, shade on the bottom and right.
    // Outer edge gets the opposite treatment. This is what stops a frame
    // reading as a flat border.
    const bevel = Math.max(1, Math.min(fw * 0.16, pxPerCm * 0.55));
    const ix = -innerW / 2;
    const iy = -innerH / 2;
    ctx.fillStyle = "rgba(255,252,244,0.5)";
    ctx.fillRect(ix, iy, innerW, bevel); // top lip, lit
    ctx.fillRect(ix, iy, bevel, innerH); // left lip, lit
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(ix, iy + innerH - bevel, innerW, bevel);
    ctx.fillRect(ix + innerW - bevel, iy, bevel, innerH);
    ctx.fillStyle = "rgba(255,252,244,0.28)";
    ctx.fillRect(-totalW / 2, -totalH / 2, totalW, Math.max(1, bevel * 0.7));
    ctx.fillRect(-totalW / 2, -totalH / 2, Math.max(1, bevel * 0.7), totalH);
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.fillRect(-totalW / 2, totalH / 2 - Math.max(1, bevel * 0.7), totalW, Math.max(1, bevel * 0.7));
    ctx.fillRect(totalW / 2 - Math.max(1, bevel * 0.7), -totalH / 2, Math.max(1, bevel * 0.7), totalH);
  }
  if (matW > 0) {
    paintRingSides(ctx, -innerW / 2, -innerH / 2, innerW / 2, innerH / 2, matW, (c, len, w, side) => {
      paintMatSide(c, matColor, spec.mat?.texture, len, w, side);
    });
  }
  if (trim && (trim.at === "mat" || trim.at === "both")) {
    const tw = Math.max(1, trim.width * 100 * pxPerCm);
    paintRingSides(ctx, -innerW / 2, -innerH / 2, innerW / 2, innerH / 2, tw, (c, len, w) => {
      paintTrimSide(c, trim.color, len, w);
    });
  }
  if (trim && (trim.at === "artwork" || trim.at === "both")) {
    const tw = Math.max(1, trim.width * 100 * pxPerCm);
    paintRingSides(ctx, -wPx / 2 - tw, -hPx / 2 - tw, wPx / 2 + tw, hPx / 2 + tw, tw, (c, len, w) => {
      paintTrimSide(c, trim.color, len, w);
    });
  }
  if (spec.recess > 0 && (spec.trayColor || floatGapPx > 0)) {
    const d = Math.max(4, spec.recess * 100 * pxPerCm * 0.5);
    drawInnerShadow(ctx, -innerW / 2, -innerH / 2, innerW, innerH, d, 0.22);
  }

  // The artwork itself (cover-fit, centred).
  ctx.save();
  ctx.beginPath();
  ctx.rect(-wPx / 2, -hPx / 2, wPx, hPx);
  ctx.clip();
  if (img) {
    const scale = Math.max(wPx / img.naturalWidth, hPx / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  } else {
    drawPlaceholderArt(ctx, -wPx / 2, -hPx / 2, wPx, hPx, item);
  }
  if (matW > 0) {
    drawInnerShadow(ctx, -wPx / 2, -hPx / 2, wPx, hPx, Math.max(3, matW * 0.18), 0.16);
  }
  // Glass: a subtle diagonal sheen band, as a window reflection reads.
  // Clear glass shows the band, non-reflective barely lifts the blacks,
  // museum glass is almost invisible.
  const glass: Glass = spec.glass ?? "none";
  if (glass === "clear" || glass === "museum") {
    const strength = glass === "clear" ? 1 : 0.35;
    const g = ctx.createLinearGradient(-wPx / 2, -hPx / 2, wPx * 0.35, hPx / 2);
    g.addColorStop(0, `rgba(255,255,255,${0.16 * strength})`);
    g.addColorStop(0.32, `rgba(255,255,255,${0.02 * strength})`);
    g.addColorStop(0.48, `rgba(255,255,255,${0.11 * strength})`);
    g.addColorStop(0.62, `rgba(255,255,255,${0.015 * strength})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-wPx / 2, -hPx / 2, wPx, hPx);
  } else if (glass === "non-reflective") {
    ctx.fillStyle = "rgba(255,255,255,0.04)";
    ctx.fillRect(-wPx / 2, -hPx / 2, wPx, hPx);
  }
  ctx.restore();
  if (floatGapPx > 0) {
    const d = Math.max(5, spec.recess * 100 * pxPerCm * 0.6 + 4);
    drawOuterShadow(ctx, -wPx / 2, -hPx / 2, wPx, hPx, d, 0.32);
  }
  if (matW > 0) {
    const bw = Math.max(1, matW * 0.07);
    ctx.strokeStyle = "rgba(0,0,0,0.28)";
    ctx.lineWidth = bw;
    ctx.strokeRect(-wPx / 2 - floatGapPx - bw / 2, -hPx / 2 - floatGapPx - bw / 2, wPx + floatGapPx * 2 + bw, hPx + floatGapPx * 2 + bw);
  }
  ctx.restore();
}

export type Guide = { orientation: "v" | "h"; atCm: number; kind: "centre" | "eye" | "align" };

/**
 * Full render at the canvas resolution. Preview and export call this
 * exact function; the export passes no overlay, so the download is the
 * preview without selection chrome.
 */
export function drawMockup(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  cfg: MockupConfig,
  images: Map<string, HTMLImageElement | null>,
  wall: WallDef,
  framePhotos: Map<string, HTMLImageElement | null>,
  wallPhoto: HTMLImageElement | null = null,
  overlay?: { selectedKey?: string | null; guides?: Guide[]; showEyeLevel?: boolean },
) {
  const geo = sceneGeometry(W, H, cfg, wall);
  if (wall.kind === "room") {
    drawRoomScene(ctx, W, H, wall, geo);
  } else if (wallPhoto) {
    const scale = Math.max(W / wallPhoto.naturalWidth, H / wallPhoto.naturalHeight);
    const dw = wallPhoto.naturalWidth * scale;
    const dh = wallPhoto.naturalHeight * scale;
    ctx.drawImage(wallPhoto, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = wall.wall;
    ctx.fillRect(0, 0, W, geo.floorY);
    ctx.fillStyle = wall.floor;
    ctx.fillRect(0, geo.floorY, W, H - geo.floorY);
  }

  for (const item of cfg.items) {
    const spec = resolveFrameSpec(item.frame);
    const rect = itemRectPx(item, geo);
    drawFramedArtwork(
      ctx,
      item.imageUrl ? images.get(item.imageUrl) ?? null : null,
      item,
      rect.cx,
      rect.cy,
      geo.pxPerCm,
      spec.photo ? framePhotos.get(spec.photo) ?? null : null,
      { shadow: cfg.shadow, shadowStrength: cfg.shadowStrength, tilt: cfg.tilt },
    );
  }

  // Lighting tint + brightness over the whole composed scene.
  const tint =
    cfg.lighting === "warm"
      ? "rgba(255, 190, 110, 0.10)"
      : cfg.lighting === "cool"
        ? "rgba(140, 180, 255, 0.10)"
        : "rgba(255,255,255,0.02)";
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, W, H);
  if (cfg.brightness !== 1) {
    ctx.fillStyle = cfg.brightness > 1 ? `rgba(255,255,255,${(cfg.brightness - 1) * 0.7})` : `rgba(0,0,0,${(1 - cfg.brightness) * 0.7})`;
    ctx.fillRect(0, 0, W, H);
  }

  if (!overlay) return;
  // Preview-only chrome: eye-level line, alignment guides, selection.
  const drawGuide = (guide: Guide) => {
    ctx.save();
    ctx.strokeStyle = guide.kind === "eye" ? "rgba(176,120,40,0.85)" : "rgba(40,110,200,0.8)";
    ctx.lineWidth = Math.max(1, W / 900);
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    if (guide.orientation === "v") {
      const x = guide.atCm * geo.pxPerCm;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, geo.floorY);
    } else {
      const y = geo.floorY - guide.atCm * geo.pxPerCm;
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();
    ctx.restore();
  };
  if (overlay.showEyeLevel) drawGuide({ orientation: "h", atCm: EYE_LEVEL_CM, kind: "eye" });
  for (const guide of overlay.guides ?? []) drawGuide(guide);

  const selected = cfg.items.find((i) => i.key === overlay.selectedKey);
  if (selected) {
    const rect = itemRectPx(selected, geo);
    const pad = Math.max(4, geo.pxPerCm * 1.2);
    ctx.save();
    ctx.strokeStyle = "rgba(26,26,26,0.9)";
    ctx.lineWidth = Math.max(1.5, W / 700);
    ctx.setLineDash([]);
    ctx.strokeRect(rect.x - pad, rect.y - pad, rect.w + pad * 2, rect.h + pad * 2);
    // Corner resize handle (bottom right), big enough for a fingertip.
    const hs = Math.max(16, geo.pxPerCm * 5);
    const hx = rect.x + rect.w + pad - hs / 2;
    const hy = rect.y + rect.h + pad - hs / 2;
    ctx.fillStyle = "#1a1a1a";
    roundRect(ctx, hx, hy, hs, hs, hs * 0.28);
    ctx.fill();
    ctx.strokeStyle = "#fdfdfc";
    ctx.lineWidth = Math.max(1.5, hs * 0.09);
    ctx.beginPath();
    ctx.moveTo(hx + hs * 0.32, hy + hs * 0.68);
    ctx.lineTo(hx + hs * 0.68, hy + hs * 0.32);
    ctx.moveTo(hx + hs * 0.5, hy + hs * 0.7);
    ctx.lineTo(hx + hs * 0.7, hy + hs * 0.5);
    ctx.stroke();
    // Size readout chip above the frame.
    const label = `${Math.round(selected.widthCm)} × ${Math.round(selected.heightCm)} cm`;
    ctx.font = `600 ${Math.max(12, geo.pxPerCm * 4.4)}px system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    const chipH = Math.max(20, geo.pxPerCm * 7);
    const chipX = Math.min(Math.max(4, rect.cx - tw / 2 - 10), W - tw - 24);
    const chipY = Math.max(4, rect.y - pad - chipH - 6);
    ctx.fillStyle = "rgba(26,26,26,0.92)";
    roundRect(ctx, chipX, chipY, tw + 20, chipH, chipH / 2);
    ctx.fill();
    ctx.fillStyle = "#fdfdfc";
    ctx.textBaseline = "middle";
    ctx.fillText(label, chipX + 10, chipY + chipH / 2 + 1);
    ctx.restore();
  }
}


// ---------------------------------------------------------------------------
// Items, config migration and saved mockups
// ---------------------------------------------------------------------------

function itemFromArtwork(art: MockupArtwork, wall: WallDef, wallWidthCm: number, offsetCm = 0): WallItem {
  const dims = parseDimensionsCm(art.dimensions) ?? { w: 100, h: 80 };
  return {
    key: newKey(),
    artworkId: art.id,
    title: art.title,
    imageUrl: art.imageUrl,
    dimensions: art.dimensions,
    medium: art.medium,
    year: art.year,
    color: art.color,
    accent: art.accent,
    libraryOnly: !!art.libraryOnly,
    frame: art.frame || "wood",
    widthCm: dims.w,
    heightCm: dims.h,
    xCm: ((wall.posX ?? 50) / 100) * wallWidthCm + offsetCm,
    hangCm: wall.hangCm ?? EYE_LEVEL_CM,
  };
}

function itemFromLibraryWork(work: LibraryPickerWork, wall: WallDef, wallWidthCm: number, offsetCm = 0): WallItem {
  return itemFromArtwork(
    {
      id: work.id,
      title: work.title,
      medium: work.medium,
      dimensions: work.dimensions,
      year: work.year,
      color: "#e8e2d5",
      accent: "#c9b896",
      imageUrl: work.imageUrl,
      exhibitionTitle: "My artworks",
      frame: work.frame || "wood",
      libraryOnly: true,
    },
    wall,
    wallWidthCm,
    offsetCm,
  );
}

function defaultConfig(artworks: MockupArtwork[], initialArtworkId?: string): MockupConfig {
  const wall = MOCKUP_WALLS[0];
  const art =
    artworks.find((a) => a.id === initialArtworkId) ?? artworks[0];
  return {
    version: 2,
    scene: wall.id,
    items: art ? [itemFromArtwork(art, wall, wall.wallWidthCm)] : [],
    wallWidthCm: wall.wallWidthCm,
    tilt: 0,
    lighting: "daylight",
    shadow: true,
    shadowStrength: 50,
    brightness: 1,
    spacing: 12,
    resolution: "2k",
    format: "png",
  };
}

/**
 * Read a saved config of either generation. Version 2 carries item
 * snapshots (imageUrl and title included), so a library-only work
 * restores after reload even when it is not in the current artwork
 * list. Legacy configs (arrangement + artworkIds + one shared size and
 * frame) are migrated into free items at the same placement.
 */
function configFromSaved(data: Record<string, unknown>, artworks: MockupArtwork[]): MockupConfig {
  const base = defaultConfig([], undefined);
  const sceneId = typeof data.scene === "string" ? data.scene : base.scene;
  const wall = MOCKUP_WALLS.find((w) => w.id === sceneId) ?? MOCKUP_WALLS[0];
  const common: MockupConfig = {
    ...base,
    scene: wall.id,
    wallWidthCm: typeof data.wallWidthCm === "number" ? data.wallWidthCm : wall.wallWidthCm,
    tilt: typeof data.tilt === "number" ? data.tilt : 0,
    lighting: (["warm", "cool", "daylight"].includes(data.lighting as string) ? data.lighting : "daylight") as Lighting,
    shadow: data.shadow !== false,
    shadowStrength: typeof data.shadowStrength === "number" ? data.shadowStrength : 50,
    brightness: typeof data.brightness === "number" ? data.brightness : 1,
    spacing: typeof data.spacing === "number" ? data.spacing : 12,
    resolution: (["1080p", "2k", "4k"].includes(data.resolution as string) ? data.resolution : "2k") as MockupConfig["resolution"],
    format: (["png", "jpeg", "webp"].includes(data.format as string) ? data.format : "png") as ExportFormat,
    items: [],
  };

  if (Array.isArray(data.items)) {
    common.items = (data.items as Partial<WallItem>[])
      .filter((i) => i && typeof i === "object")
      .map((i) => {
        // Refresh the snapshot from the live list when the work is
        // there (newer image or title), keep the saved placement/frame.
        const live = artworks.find((a) => a.id === i.artworkId);
        return {
          key: typeof i.key === "string" ? i.key : newKey(),
          artworkId: String(i.artworkId ?? ""),
          title: live?.title ?? String(i.title ?? "Untitled"),
          imageUrl: live?.imageUrl ?? (typeof i.imageUrl === "string" ? i.imageUrl : null),
          dimensions: live?.dimensions ?? String(i.dimensions ?? ""),
          medium: live?.medium ?? String(i.medium ?? ""),
          year: live?.year ?? String(i.year ?? ""),
          color: live?.color ?? String(i.color ?? "#e8e2d5"),
          accent: live?.accent ?? String(i.accent ?? "#c9b896"),
          libraryOnly: live ? !!live.libraryOnly : !!i.libraryOnly,
          frame: typeof i.frame === "string" ? i.frame : live?.frame ?? "wood",
          widthCm: typeof i.widthCm === "number" ? i.widthCm : 100,
          heightCm: typeof i.heightCm === "number" ? i.heightCm : 80,
          xCm: typeof i.xCm === "number" ? i.xCm : common.wallWidthCm / 2,
          hangCm: typeof i.hangCm === "number" ? i.hangCm : EYE_LEVEL_CM,
        } satisfies WallItem;
      });
    return common;
  }

  // Legacy migration.
  const ids = Array.isArray(data.artworkIds) ? (data.artworkIds as string[]) : [];
  const widthCm = typeof data.widthCm === "number" ? data.widthCm : 100;
  const heightCm = typeof data.heightCm === "number" ? data.heightCm : 80;
  const posX = typeof data.posX === "number" ? data.posX : wall.posX ?? 50;
  const hangCm = typeof data.hangCm === "number" ? data.hangCm : wall.hangCm ?? EYE_LEVEL_CM;
  const arrangement = (typeof data.arrangement === "string" ? data.arrangement : "single") as Arrangement;
  let frame = typeof data.frame === "string" ? data.frame : "wood";
  // Fold the legacy shared mat and glass into each item's frame config.
  const legacyGlass = typeof data.glass === "string" ? (data.glass as Glass) : "none";
  if (data.matOn === true || legacyGlass !== "none") {
    const config = effectiveFrameConfig(frame);
    const encoded = encodeFrameConfig({
      ...config,
      matWidth: data.matOn === true ? Math.max(config.matWidth, 0.07) : config.matWidth,
      matColor: typeof data.matColor === "string" ? data.matColor : config.matColor,
      glass: legacyGlass,
    });
    if (encoded) frame = encoded;
  }
  const count = ARRANGEMENT_COUNT[arrangement] ?? 1;
  const s = common.spacing;
  const offsets: { dx: number; dy: number; scale: number }[] =
    arrangement === "diptych"
      ? [{ dx: -(widthCm + s) / 2, dy: 0, scale: 1 }, { dx: (widthCm + s) / 2, dy: 0, scale: 1 }]
      : arrangement === "triptych"
        ? [{ dx: -(widthCm + s), dy: 0, scale: 1 }, { dx: 0, dy: 0, scale: 1 }, { dx: widthCm + s, dy: 0, scale: 1 }]
        : arrangement === "grid"
          ? [
              { dx: -(widthCm + s) / 2, dy: (heightCm + s) / 2, scale: 1 },
              { dx: (widthCm + s) / 2, dy: (heightCm + s) / 2, scale: 1 },
              { dx: -(widthCm + s) / 2, dy: -(heightCm + s) / 2, scale: 1 },
              { dx: (widthCm + s) / 2, dy: -(heightCm + s) / 2, scale: 1 },
            ]
          : arrangement === "salon"
            ? [
                { dx: 0, dy: heightCm * 0.35, scale: 1 },
                { dx: -(widthCm * 0.62 + s), dy: -heightCm * 0.42, scale: 0.62 },
                { dx: widthCm * 0.62 + s, dy: -heightCm * 0.42, scale: 0.62 },
                { dx: -(widthCm * 0.62 + s), dy: heightCm * 0.35, scale: 0.62 },
                { dx: widthCm * 0.62 + s, dy: heightCm * 0.35, scale: 0.62 },
              ]
            : [{ dx: 0, dy: 0, scale: 1 }];
  common.items = offsets.slice(0, count).flatMap((offset, i) => {
    const art = artworks.find((a) => a.id === ids[i]) ?? artworks.find((a) => a.id === ids[0]);
    if (!art) return [];
    const item = itemFromArtwork(art, wall, common.wallWidthCm);
    return [{
      ...item,
      frame,
      widthCm: Math.round(widthCm * offset.scale),
      heightCm: Math.round(heightCm * offset.scale),
      xCm: (posX / 100) * common.wallWidthCm + offset.dx,
      hangCm: hangCm + offset.dy,
    }];
  });
  return common;
}

type SavedMockup = {
  id: string;
  title: string;
  data: Record<string, unknown>;
  updatedAt: string;
};

async function apiListSaved(): Promise<SavedMockup[]> {
  const res = await fetch("/api/saved-work?kind=mockup");
  if (!res.ok) throw new Error("Could not load your saved mockups.");
  const json = (await res.json()) as { saved: SavedMockup[] };
  return json.saved ?? [];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function MockupStudio({
  artworks,
  initialArtworkId,
  externalPick,
  artistName,
  onAddLibraryWork,
}: {
  artworks: MockupArtwork[];
  initialArtworkId?: string;
  // A work picked in the shared library picker (parent toolbar): hang
  // it here too. The nonce makes a repeat pick count again.
  externalPick?: { id: string; nonce: number } | null;
  artistName?: string;
  // Register a work added from this view's own picker in the parent
  // list, so the Frames tab can frame it too.
  onAddLibraryWork?: (work: LibraryPickerWork) => void;
}) {
  const t = useT();
  const [cfg, setCfg] = useState<MockupConfig>(() => defaultConfig(artworks, initialArtworkId));
  const [selectedKey, setSelectedKey] = useState<string | null>(() => cfg.items[0]?.key ?? null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [images, setImages] = useState<Map<string, HTMLImageElement | null>>(new Map());
  const [framePhotos, setFramePhotos] = useState<Map<string, HTMLImageElement | null>>(new Map());
  const [wallPhoto, setWallPhoto] = useState<HTMLImageElement | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);
  const [wallFilter, setWallFilter] = useState("all");
  const [rendering, setRendering] = useState(false);
  const [renderMsg, setRenderMsg] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedMockup[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [saveTitle, setSaveTitle] = useState("");
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const imgCache = useRef(new Map<string, HTMLImageElement>());
  const dragRef = useRef<{
    mode: "move" | "resize";
    key: string;
    startX: number;
    startY: number;
    item: WallItem;
    moved: boolean;
  } | null>(null);

  const wall = useMemo(() => MOCKUP_WALLS.find((w) => w.id === cfg.scene) ?? MOCKUP_WALLS[0], [cfg.scene]);
  const visibleWalls = useMemo(
    () => (wallFilter === "all" ? MOCKUP_WALLS : MOCKUP_WALLS.filter((w) => w.category === wallFilter)),
    [wallFilter],
  );
  const selected = cfg.items.find((i) => i.key === selectedKey) ?? cfg.items[0] ?? null;
  const listedDims = selected ? parseDimensionsCm(selected.dimensions) : null;
  const scalePct = selected && listedDims ? Math.round((selected.widthCm / listedDims.w) * 100) : 100;

  const update = useCallback((patch: Partial<MockupConfig>) => {
    setCfg((c) => ({ ...c, ...patch }));
  }, []);

  const updateItem = useCallback((key: string, patch: Partial<WallItem>) => {
    setCfg((c) => ({ ...c, items: c.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }));
  }, []);

  // A frame saved in the Frames tab lands here live: when the artwork's
  // saved frame changes in the parent list, items showing that work
  // adopt it (unless the change is the one already on the wall).
  const lastFrameSync = useRef(new Map<string, string>());
  useEffect(() => {
    for (const art of artworks) {
      const frame = art.frame ?? "";
      if (lastFrameSync.current.get(art.id) === frame) continue;
      const first = !lastFrameSync.current.has(art.id);
      lastFrameSync.current.set(art.id, frame);
      if (first || !frame) continue;
      setCfg((c) => ({
        ...c,
        items: c.items.map((i) => (i.artworkId === art.id ? { ...i, frame } : i)),
      }));
    }
  }, [artworks]);

  // Parent library pick: select the work if it already hangs here,
  // otherwise swap it into the selected item (or hang it first).
  const lastExternalNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!externalPick || externalPick.nonce === lastExternalNonce.current) return;
    const art = artworks.find((a) => a.id === externalPick.id);
    if (!art) return;
    lastExternalNonce.current = externalPick.nonce;
    setCfg((c) => {
      const existing = c.items.find((i) => i.artworkId === art.id);
      if (existing) {
        setSelectedKey(existing.key);
        return c;
      }
      const wallDef = MOCKUP_WALLS.find((w) => w.id === c.scene) ?? MOCKUP_WALLS[0];
      if (c.items.length === 0) {
        const item = itemFromArtwork(art, wallDef, c.wallWidthCm);
        setSelectedKey(item.key);
        return { ...c, items: [item] };
      }
      const targetKey = c.items.some((i) => i.key === selectedKey) ? selectedKey : c.items[0].key;
      return {
        ...c,
        items: c.items.map((i) => {
          if (i.key !== targetKey) return i;
          const fresh = itemFromArtwork(art, wallDef, c.wallWidthCm);
          return { ...fresh, key: i.key, xCm: i.xCm, hangCm: i.hangCm };
        }),
      };
    });
    // selectedKey is read for the swap target only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalPick, artworks]);

  const addArtwork = useCallback(
    (art: MockupArtwork) => {
      setCfg((c) => {
        const wallDef = MOCKUP_WALLS.find((w) => w.id === c.scene) ?? MOCKUP_WALLS[0];
        // New works land beside the current group, at eye level.
        const rightEdge = c.items.reduce((max, i) => Math.max(max, i.xCm + itemOuterCm(i).w / 2), 0);
        const item = itemFromArtwork(art, wallDef, c.wallWidthCm);
        if (c.items.length > 0) {
          item.xCm = Math.min(c.wallWidthCm - itemOuterCm(item).w / 2 - 4, rightEdge + c.spacing + itemOuterCm(item).w / 2);
          item.hangCm = EYE_LEVEL_CM;
        }
        setSelectedKey(item.key);
        return { ...c, items: [...c.items, item] };
      });
    },
    [],
  );

  const addLibraryWork = useCallback(
    (work: LibraryPickerWork) => {
      onAddLibraryWork?.(work);
      setCfg((c) => {
        const wallDef = MOCKUP_WALLS.find((w) => w.id === c.scene) ?? MOCKUP_WALLS[0];
        const rightEdge = c.items.reduce((max, i) => Math.max(max, i.xCm + itemOuterCm(i).w / 2), 0);
        const item = itemFromLibraryWork(work, wallDef, c.wallWidthCm);
        if (c.items.length > 0) {
          item.xCm = Math.min(c.wallWidthCm - itemOuterCm(item).w / 2 - 4, rightEdge + c.spacing + itemOuterCm(item).w / 2);
          item.hangCm = EYE_LEVEL_CM;
        }
        setSelectedKey(item.key);
        return { ...c, items: [...c.items, item] };
      });
    },
    [onAddLibraryWork],
  );

  const duplicateSelected = useCallback(() => {
    if (!selected) return;
    const copy: WallItem = {
      ...selected,
      key: newKey(),
      xCm: Math.min(cfg.wallWidthCm - 10, selected.xCm + itemOuterCm(selected).w + cfg.spacing),
    };
    setCfg((c) => ({ ...c, items: [...c.items, copy] }));
    setSelectedKey(copy.key);
  }, [selected, cfg.wallWidthCm, cfg.spacing]);

  const deleteSelected = useCallback(() => {
    if (!selected) return;
    setCfg((c) => {
      const items = c.items.filter((i) => i.key !== selected.key);
      setSelectedKey(items[0]?.key ?? null);
      return { ...c, items };
    });
  }, [selected]);

  // Quick layouts: arrange the current items (duplicating the selected
  // work when the layout needs more pieces than the wall has).
  const applyArrangement = useCallback(
    (arrangement: Arrangement) => {
      setCfg((c) => {
        const count = ARRANGEMENT_COUNT[arrangement];
        let items = [...c.items];
        const seed = items.find((i) => i.key === selectedKey) ?? items[0];
        if (!seed) return c;
        while (items.length < count) items.push({ ...seed, key: newKey() });
        items = items.slice(0, count);
        const s = c.spacing;
        const w = seed.widthCm;
        const h = seed.heightCm;
        const slots: { dx: number; dy: number; scale: number }[] =
          arrangement === "diptych"
            ? [{ dx: -(w + s) / 2, dy: 0, scale: 1 }, { dx: (w + s) / 2, dy: 0, scale: 1 }]
            : arrangement === "triptych"
              ? [{ dx: -(w + s), dy: 0, scale: 1 }, { dx: 0, dy: 0, scale: 1 }, { dx: w + s, dy: 0, scale: 1 }]
              : arrangement === "grid"
                ? [
                    { dx: -(w + s) / 2, dy: (h + s) / 2, scale: 1 },
                    { dx: (w + s) / 2, dy: (h + s) / 2, scale: 1 },
                    { dx: -(w + s) / 2, dy: -(h + s) / 2, scale: 1 },
                    { dx: (w + s) / 2, dy: -(h + s) / 2, scale: 1 },
                  ]
                : arrangement === "salon"
                  ? [
                      { dx: 0, dy: h * 0.35, scale: 1 },
                      { dx: -(w * 0.62 + s), dy: -h * 0.42, scale: 0.62 },
                      { dx: w * 0.62 + s, dy: -h * 0.42, scale: 0.62 },
                      { dx: -(w * 0.62 + s), dy: h * 0.35, scale: 0.62 },
                      { dx: w * 0.62 + s, dy: h * 0.35, scale: 0.62 },
                    ]
                  : [{ dx: 0, dy: 0, scale: 1 }];
        const centreX = c.wallWidthCm / 2;
        return {
          ...c,
          items: items.map((item, i) => ({
            ...item,
            widthCm: Math.round((parseDimensionsCm(item.dimensions)?.w ?? item.widthCm) * slots[i].scale),
            heightCm: Math.round((parseDimensionsCm(item.dimensions)?.h ?? item.heightCm) * slots[i].scale),
            xCm: centreX + slots[i].dx,
            hangCm: EYE_LEVEL_CM + slots[i].dy,
          })),
        };
      });
    },
    [selectedKey],
  );

  const pickWall = useCallback((w: WallDef) => {
    setCfg((c) => {
      // Keep relative placement when the assumed wall width changes:
      // positions scale with the wall so the composition survives.
      const ratio = w.wallWidthCm / c.wallWidthCm;
      return {
        ...c,
        scene: w.id,
        wallWidthCm: w.wallWidthCm,
        items: c.items.map((i) => ({ ...i, xCm: i.xCm * ratio })),
      };
    });
  }, []);

  // Load artwork images (cached, CORS-safe so export stays possible).
  useEffect(() => {
    let cancelled = false;
    const urls = [...new Set(cfg.items.map((i) => i.imageUrl).filter((u): u is string => !!u))];
    (async () => {
      const next = new Map<string, HTMLImageElement | null>();
      let failed: string | null = null;
      for (const url of urls) {
        const cached = imgCache.current.get(url);
        if (cached) {
          next.set(url, cached);
          continue;
        }
        try {
          const img = await loadImage(url);
          imgCache.current.set(url, img);
          next.set(url, img);
        } catch {
          next.set(url, null);
          failed = url;
        }
      }
      if (!cancelled) {
        setImages(next);
        setImgError(
          failed
            ? "One artwork image could not load with export permission. The preview uses a colour stand-in for it, check the artwork image and try again."
            : null,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cfg.items]);

  // Load moulding photos for the frames in use.
  useEffect(() => {
    let cancelled = false;
    const photos = [
      ...new Set(
        cfg.items
          .map((i) => resolveFrameSpec(i.frame).photo)
          .filter((p): p is string => !!p),
      ),
    ];
    (async () => {
      const next = new Map<string, HTMLImageElement | null>();
      for (const photo of photos) {
        const cached = imgCache.current.get(photo);
        if (cached) {
          next.set(photo, cached);
          continue;
        }
        try {
          const img = await loadImage(photo);
          imgCache.current.set(photo, img);
          next.set(photo, img);
        } catch {
          next.set(photo, null);
        }
      }
      if (!cancelled) setFramePhotos(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [cfg.items]);

  // Load the wall photo for photo scenes.
  useEffect(() => {
    let cancelled = false;
    if (wall.kind !== "photo" || !wall.file) {
      setWallPhoto(null);
      return;
    }
    const cached = imgCache.current.get(wall.file);
    if (cached) {
      setWallPhoto(cached);
      return;
    }
    loadImage(wall.file)
      .then((img) => {
        imgCache.current.set(wall.file!, img);
        if (!cancelled) setWallPhoto(img);
      })
      .catch(() => {
        if (!cancelled) setWallPhoto(null);
      });
    return () => {
      cancelled = true;
    };
  }, [wall]);

  // Preview redraw: same renderer as the export, plus overlay chrome.
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawMockup(ctx, canvas.width, canvas.height, cfg, images, wall, framePhotos, wallPhoto, {
      selectedKey: selected?.key ?? null,
      guides,
      showEyeLevel: guides.length > 0,
    });
  }, [cfg, images, wall, framePhotos, wallPhoto, selected, guides]);

  // Saved mockups list.
  useEffect(() => {
    let cancelled = false;
    apiListSaved()
      .then((rows) => {
        if (!cancelled) setSaved(rows);
      })
      .catch(() => {
        if (!cancelled) setSaveMsg("Could not load your saved mockups.");
      })
      .finally(() => {
        if (!cancelled) setSavedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshSaved = useCallback(async () => {
    try {
      setSaved(await apiListSaved());
    } catch {
      setSaveMsg("Could not refresh your saved mockups.");
    }
  }, []);

  // --- Drag, resize, snap ---------------------------------------------------
  const canvasPoint = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = previewRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = previewRef.current;
      if (!canvas) return;
      const point = canvasPoint(event);
      const geo = sceneGeometry(canvas.width, canvas.height, cfg, wall);
      // Resize handle of the selected item first.
      if (selected) {
        const rect = itemRectPx(selected, geo);
        const pad = Math.max(4, geo.pxPerCm * 1.2);
        const hs = Math.max(16, geo.pxPerCm * 5);
        const hx = rect.x + rect.w + pad;
        const hy = rect.y + rect.h + pad;
        if (Math.abs(point.x - hx) <= hs && Math.abs(point.y - hy) <= hs) {
          dragRef.current = { mode: "resize", key: selected.key, startX: point.x, startY: point.y, item: selected, moved: false };
          canvas.setPointerCapture(event.pointerId);
          return;
        }
      }
      for (let i = cfg.items.length - 1; i >= 0; i--) {
        const item = cfg.items[i];
        const rect = itemRectPx(item, geo);
        if (point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h) {
          setSelectedKey(item.key);
          dragRef.current = { mode: "move", key: item.key, startX: point.x, startY: point.y, item, moved: false };
          canvas.setPointerCapture(event.pointerId);
          return;
        }
      }
      // Clicking empty wall keeps the current selection, so the frame
      // and size controls never vanish mid-edit.
    },
    [canvasPoint, cfg, wall, selected],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      const canvas = previewRef.current;
      if (!drag || !canvas) return;
      const point = canvasPoint(event);
      const geo = sceneGeometry(canvas.width, canvas.height, cfg, wall);
      const dxCm = (point.x - drag.startX) / geo.pxPerCm;
      const dyCm = (point.y - drag.startY) / geo.pxPerCm;
      if (Math.abs(dxCm) + Math.abs(dyCm) > 0.4) drag.moved = true;

      if (drag.mode === "resize") {
        // Corner resize from the centre, aspect kept: the readout chip
        // shows the live cm size, the panel shows the scale percent.
        const start = drag.item;
        const ratio = start.heightCm / Math.max(1, start.widthCm);
        const nextW = Math.min(400, Math.max(15, start.widthCm + dxCm * 2));
        updateItem(drag.key, { widthCm: Math.round(nextW), heightCm: Math.round(nextW * ratio) });
        return;
      }

      let nextX = drag.item.xCm + dxCm;
      let nextHang = drag.item.hangCm - dyCm;
      const outer = itemOuterCm(drag.item);
      nextX = Math.min(cfg.wallWidthCm - outer.w / 4, Math.max(outer.w / 4, nextX));
      nextHang = Math.min(260, Math.max(45, nextHang));

      // Snapping: wall centre, eye level, and alignment with the other
      // works (centres and edges). Threshold about 8 preview px.
      const threshold = 8 / geo.pxPerCm;
      const active: Guide[] = [];
      const snapX = (value: number, targets: { at: number; kind: Guide["kind"] }[]) => {
        for (const target of targets) {
          if (Math.abs(value - target.at) <= threshold) {
            active.push({ orientation: "v", atCm: target.at, kind: target.kind });
            return target.at;
          }
        }
        return value;
      };
      const snapY = (value: number, targets: { at: number; kind: Guide["kind"] }[]) => {
        for (const target of targets) {
          if (Math.abs(value - target.at) <= threshold) {
            active.push({ orientation: "h", atCm: target.at, kind: target.kind });
            return target.at;
          }
        }
        return value;
      };
      const xTargets: { at: number; kind: Guide["kind"] }[] = [{ at: cfg.wallWidthCm / 2, kind: "centre" }];
      const yTargets: { at: number; kind: Guide["kind"] }[] = [{ at: EYE_LEVEL_CM, kind: "eye" }];
      for (const other of cfg.items) {
        if (other.key === drag.key) continue;
        const otherOuter = itemOuterCm(other);
        xTargets.push({ at: other.xCm, kind: "align" });
        xTargets.push({ at: other.xCm - otherOuter.w / 2 + outer.w / 2, kind: "align" });
        xTargets.push({ at: other.xCm + otherOuter.w / 2 - outer.w / 2, kind: "align" });
        yTargets.push({ at: other.hangCm, kind: "align" });
        yTargets.push({ at: other.hangCm + otherOuter.h / 2 - outer.h / 2, kind: "align" });
        yTargets.push({ at: other.hangCm - otherOuter.h / 2 + outer.h / 2, kind: "align" });
      }
      nextX = snapX(nextX, xTargets);
      nextHang = snapY(nextHang, yTargets);
      setGuides(active);
      updateItem(drag.key, { xCm: Math.round(nextX * 10) / 10, hangCm: Math.round(nextHang * 10) / 10 });
    },
    [canvasPoint, cfg, wall, updateItem],
  );

  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    setGuides([]);
  }, []);

  const onCanvasKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLCanvasElement>) => {
      if (!selected) return;
      const step = event.shiftKey ? 5 : 1;
      const moves: Record<string, Partial<WallItem>> = {
        ArrowLeft: { xCm: selected.xCm - step },
        ArrowRight: { xCm: selected.xCm + step },
        ArrowUp: { hangCm: selected.hangCm + step },
        ArrowDown: { hangCm: selected.hangCm - step },
      };
      const patch = moves[event.key];
      if (patch) {
        event.preventDefault();
        updateItem(selected.key, patch);
      }
      if ((event.key === "Delete" || event.key === "Backspace") && cfg.items.length > 1) {
        event.preventDefault();
        deleteSelected();
      }
    },
    [selected, updateItem, deleteSelected, cfg.items.length],
  );

  // --- Export and share -----------------------------------------------------
  const renderBlob = useCallback(async (): Promise<{ blob: Blob; name: string }> => {
    const res = RESOLUTIONS[cfg.resolution];
    const canvas = document.createElement("canvas");
    canvas.width = res.w;
    canvas.height = res.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser could not create a drawing canvas.");
    drawMockup(ctx, res.w, res.h, cfg, images, wall, framePhotos, wallPhoto);
    const mime = cfg.format === "png" ? "image/png" : cfg.format === "jpeg" ? "image/jpeg" : "image/webp";
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.92));
    if (!blob) throw new Error("The export came back empty. Try PNG instead.");
    const first = cfg.items[0];
    const name = `lakisa-mockup-${(first?.title ?? "artwork").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${cfg.scene}-${cfg.resolution}.${cfg.format === "jpeg" ? "jpg" : cfg.format}`;
    return { blob, name };
  }, [cfg, images, wall, framePhotos, wallPhoto]);

  const doExport = useCallback(async () => {
    setExportError(null);
    setRenderMsg(null);
    setRendering(true);
    await new Promise((r) => setTimeout(r, 60));
    try {
      const { blob, name } = await renderBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setRenderMsg(`Exported ${RESOLUTIONS[cfg.resolution].label} as ${cfg.format.toUpperCase()}: ${name}`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setRendering(false);
    }
  }, [renderBlob, cfg.resolution, cfg.format]);

  // Share the rendered image itself (saved mockups have no public link
  // in the current infra, so the file is the shareable thing).
  const doShare = useCallback(async () => {
    setExportError(null);
    setRendering(true);
    try {
      const { blob, name } = await renderBlob();
      const file = new File([blob], name, { type: blob.type });
      const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
      if (nav.canShare?.({ files: [file] }) && navigator.share) {
        await navigator.share({ files: [file], title: cfg.items[0]?.title ?? "Artwork mockup" });
        setRenderMsg("Shared.");
      } else {
        await doExport();
        setRenderMsg("Sharing is not available in this browser, so the image was downloaded instead.");
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setExportError(err instanceof Error ? err.message : "Share failed.");
    } finally {
      setRendering(false);
    }
  }, [renderBlob, cfg.items, doExport]);

  // --- Save / load ----------------------------------------------------------
  const doSave = useCallback(async () => {
    const title = saveTitle.trim() || `${cfg.items[0]?.title ?? "Mockup"}, ${wall.label}`;
    setSaving(true);
    setSaveMsg(null);
    try {
      if (loadedId) {
        const res = await fetch("/api/saved-work", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: loadedId, title, data: cfg }),
        });
        if (!res.ok) throw new Error("Could not update this mockup.");
        setSaveMsg(`Updated “${title}”.`);
      } else {
        // Only an exhibition artwork id may go in artworkId (it is a
        // foreign key). Library-only works restore from the item
        // snapshot inside data instead.
        const first = cfg.items[0];
        const res = await fetch("/api/saved-work", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "mockup",
            title,
            data: cfg,
            ...(first && !first.libraryOnly ? { artworkId: first.artworkId } : {}),
          }),
        });
        if (!res.ok) throw new Error("Could not save this mockup.");
        const json = (await res.json()) as { saved: SavedMockup };
        setLoadedId(json.saved.id);
        setSaveMsg(`Saved “${title}”.`);
      }
      setSaveTitle("");
      await refreshSaved();
    } catch (err) {
      setSaveMsg(err instanceof Error ? err.message : "Could not save this mockup.");
    } finally {
      setSaving(false);
    }
  }, [saveTitle, cfg, wall, loadedId, refreshSaved]);

  const doLoad = useCallback(
    (row: SavedMockup) => {
      const next = configFromSaved(row.data, artworks);
      setCfg(next);
      setSelectedKey(next.items[0]?.key ?? null);
      setLoadedId(row.id);
      setSaveTitle(row.title);
      setSaveMsg(`Loaded “${row.title}”.`);
    },
    [artworks],
  );

  const doRename = useCallback(
    async (id: string) => {
      const title = renameValue.trim();
      if (!title) return;
      try {
        const res = await fetch("/api/saved-work", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, title }),
        });
        if (!res.ok) throw new Error("Could not rename this mockup.");
        setRenamingId(null);
        await refreshSaved();
      } catch {
        setSaveMsg("Could not rename this mockup.");
      }
    },
    [renameValue, refreshSaved],
  );

  const doDelete = useCallback(
    async (id: string, title: string) => {
      try {
        const res = await fetch(`/api/saved-work?id=${encodeURIComponent(id)}`, { method: "DELETE" });
        if (!res.ok) throw new Error("Could not delete this mockup.");
        if (loadedId === id) setLoadedId(null);
        setConfirmDeleteId(null);
        await refreshSaved();
        setSaveMsg(`Deleted “${title}”.`);
      } catch {
        setSaveMsg("Could not delete this mockup.");
      }
    },
    [loadedId, refreshSaved],
  );

  const goToSettings = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    panel.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
  }, []);

  // Selected item frame editing: every control writes into the item's
  // encoded frame config, so the wall, the export and a saved mockup all
  // carry the exact frame. Quick profiles set the base style and keep
  // the chosen width, mat and glass.
  const selectedConfig = selected ? effectiveFrameConfig(selected.frame) : null;
  const patchSelectedFrame = useCallback(
    (patch: Partial<ReturnType<typeof effectiveFrameConfig>>) => {
      if (!selected) return;
      const encoded = encodeFrameConfig({ ...effectiveFrameConfig(selected.frame), ...patch });
      if (encoded) updateItem(selected.key, { frame: encoded });
    },
    [selected, updateItem],
  );
  const applyQuickProfile = useCallback(
    (variant: FrameVariant) => {
      if (!selected) return;
      if (variant === "none") {
        updateItem(selected.key, { frame: "none" });
        return;
      }
      const current = effectiveFrameConfig(selected.frame);
      const base = effectiveFrameConfig(variant);
      const encoded = encodeFrameConfig({
        ...base,
        width: current.width || base.width,
        matWidth: current.matWidth,
        matColor: current.matColor,
        glass: current.glass,
      });
      if (encoded) updateItem(selected.key, { frame: encoded });
    },
    [selected, updateItem],
  );

  return (
    <div className="ms-wrap">
      <style>{`
        .ms-wrap { display: flex; flex-direction: column; gap: 20px; }
        .ms-layout { display: grid; grid-template-columns: minmax(0, 1fr) 560px; gap: 20px; align-items: start; }
        @media (min-width: 1301px) { .ms-layout { grid-template-columns: minmax(0, 1fr) 640px; } }
        @media (max-width: 900px) { .ms-layout { grid-template-columns: 1fr; } }
        @media (min-width: 901px) {
          .ms-layout { height: calc(100dvh - 300px); min-height: 560px; align-items: stretch; }
          .ms-preview { min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
          .ms-preview canvas { min-height: 0; max-height: 100%; width: auto; max-width: 100%; height: auto; object-fit: contain; margin: 0 auto; }
          .ms-panel { min-height: 0; max-height: none; overflow-y: auto; scrollbar-width: none; }
          .ms-panel::-webkit-scrollbar { display: none; }
        }
        .ms-preview { background: #fff; border: 1px solid #e8e2d6; border-radius: 12px; padding: 12px; }
        .ms-preview canvas { width: 100%; height: auto; display: block; border-radius: 6px; background: #f4f2ee; touch-action: none; cursor: grab; }
        .ms-preview canvas:active { cursor: grabbing; }
        .ms-preview canvas:focus-visible { outline: 2px solid #1a1a1a; outline-offset: 2px; }
        .ms-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
        .ms-res-group { display: flex; border: 1px solid #d9d4c9; border-radius: 999px; overflow: hidden; background: #fdfdfc; }
        .ms-res-group button { border: 0; border-right: 1px solid #d9d4c9; background: transparent; padding: 8px 12px; font-size: 12px; font-weight: 600; cursor: pointer; color: #1a1a1a; }
        .ms-res-group button:last-child { border-right: 0; }
        .ms-res-group button[aria-pressed="true"] { background: #1a1a1a; color: #fdfdfc; }
        .ms-caption { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 10px; font-size: 13px; color: #6b655c; }
        .ms-panel { background: #fff; border: 1px solid #e8e2d6; border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 12px; max-height: calc(100dvh - 300px); overflow-y: auto; overflow-x: hidden; }
        .ms-panel-head { position: sticky; top: -12px; z-index: 2; margin: -12px -12px 0; padding: 12px 12px 10px; background: #fff; border-bottom: 1px solid #e8e2d6; }
        .ms-panel-head h2 { font-family: "Fraunces", Georgia, serif; font-size: 16px; margin: 0; color: #1a1a1a; }
        .ms-panel-head p { margin: 2px 0 0; font-size: 12px; color: #6b655c; }
        .ms-section { background: #fdfdfc; border: 1px solid #e8e2d6; border-radius: 10px; padding: 12px; }
        .ms-section h3 { font-family: "Fraunces", Georgia, serif; font-size: 14px; margin: 0 0 10px; color: #1a1a1a; }
        .ms-step { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 999px; background: #1a1a1a; color: #fdfdfc; font-family: system-ui, sans-serif; font-size: 11px; font-weight: 700; margin-right: 8px; vertical-align: -4px; }
        .ms-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .ms-field { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: #4a4440; }
        .ms-field input[type="number"], .ms-field input[type="text"], .ms-field select { border: 1px solid #d9d4c9; border-radius: 8px; padding: 6px 8px; font-size: 13px; background: #fdfdfc; color: #1a1a1a; width: 100%; }
        .ms-field input[type="range"] { width: 100%; accent-color: #1a1a1a; }
        .ms-field input[type="color"] { width: 100%; height: 32px; border: 1px solid #d9d4c9; border-radius: 8px; background: #fdfdfc; padding: 2px; }
        .ms-check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #4a4440; }
        .ms-check input { accent-color: #1a1a1a; width: 16px; height: 16px; }
        .ms-chips { display: flex; flex-wrap: wrap; gap: 6px; }
        .ms-chip { border: 1px solid #d9d4c9; background: #fdfdfc; color: #1a1a1a; border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
        .ms-chip[aria-pressed="true"] { background: #1a1a1a; color: #fdfdfc; border-color: #1a1a1a; }
        .ms-profiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
        .ms-profile { display: flex; align-items: center; gap: 7px; border: 1px solid #d9d4c9; background: #fdfdfc; color: #1a1a1a; border-radius: 8px; padding: 7px 8px; font-size: 12px; font-weight: 600; cursor: pointer; text-align: left; }
        .ms-profile[aria-pressed="true"] { border-color: #1a1a1a; box-shadow: 0 0 0 1px #1a1a1a; }
        .ms-swatch { width: 20px; height: 20px; border-radius: 4px; border: 1px solid rgba(0,0,0,0.18); flex-shrink: 0; box-shadow: inset 0 0 0 3px rgba(255,255,255,0.25); }
        .ms-walls { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
        @media (max-width: 480px) { .ms-walls { grid-template-columns: 1fr; } }
        .ms-walls button { border: 1px solid #d9d4c9; border-radius: 8px; padding: 0; overflow: hidden; cursor: pointer; background: #fdfdfc; text-align: left; }
        .ms-walls button[aria-pressed="true"] { border-color: #1a1a1a; box-shadow: 0 0 0 2px #1a1a1a; }
        .ms-walls img, .ms-walls canvas { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; display: block; background: #e8e2d6; }
        .ms-walls span { display: block; font-size: 11px; line-height: 1.35; padding: 5px 6px 6px; color: #1a1a1a; }
        .ms-artlist { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
        @media (min-width: 1301px) { .ms-artlist { grid-template-columns: 1fr 1fr 1fr; } }
        .ms-art { display: flex; gap: 8px; align-items: center; border: 1px solid #e8e2d6; border-radius: 8px; padding: 3px; cursor: pointer; background: #fdfdfc; text-align: left; width: 100%; min-width: 0; }
        .ms-art[aria-pressed="true"] { border-color: #1a1a1a; box-shadow: 0 0 0 1px #1a1a1a; }
        .ms-thumb { width: 28px; height: 28px; border-radius: 4px; flex-shrink: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-size: 10px; }
        .ms-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .ms-art strong { display: block; font-size: 12px; color: #1a1a1a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ms-art small { display: block; color: #6b655c; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ms-art > span:last-child { min-width: 0; flex: 1; }
        .ms-btn { border: 1px solid #1a1a1a; background: #1a1a1a; color: #fdfdfc; border-radius: 999px; padding: 8px 14px; font-size: 13px; cursor: pointer; }
        .ms-btn:disabled { opacity: 0.5; cursor: wait; }
        .ms-btn-ghost { background: #fdfdfc; color: #1a1a1a; }
        .ms-btn-danger { background: #fdfdfc; color: #8a2f1d; border-color: #e8b4a6; }
        .ms-note { font-size: 12px; color: #6b655c; margin: 0; line-height: 1.6; }
        .ms-error { font-size: 13px; color: #8a2f1d; background: #fdf0ec; border: 1px solid #e8b4a6; border-radius: 8px; padding: 10px 12px; margin: 0; }
        .ms-ok { font-size: 13px; color: #2f5d3a; background: #eef6ef; border: 1px solid #bcd8c0; border-radius: 8px; padding: 10px 12px; margin: 0; }
        .ms-saved { display: flex; flex-direction: column; gap: 8px; }
        .ms-saved-item { display: flex; align-items: center; gap: 8px; border: 1px solid #e8e2d6; border-radius: 8px; padding: 8px 10px; background: #fdfdfc; }
        .ms-saved-item strong { flex: 1; font-size: 13px; color: #1a1a1a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .ms-saved-item button { border: 1px solid #d9d4c9; background: #fff; border-radius: 6px; padding: 4px 8px; font-size: 12px; cursor: pointer; color: #1a1a1a; }
        .ms-saved-item input { flex: 1; border: 1px solid #1a1a1a; border-radius: 6px; padding: 4px 8px; font-size: 13px; }
        .ms-export { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
        .ms-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      `}</style>

      <div className="ms-layout">
        <div className="ms-preview">
          <div className="ms-toolbar" role="group" aria-label="Download and settings">
            <button type="button" className="ms-btn" onClick={doExport} disabled={rendering || cfg.items.length === 0}>
              {rendering ? "Rendering…" : `${t("framesWallsTool", "download")} ${cfg.format.toUpperCase()} · ${cfg.resolution === "1080p" ? "1080p" : cfg.resolution.toUpperCase()}`}
            </button>
            <button type="button" className="ms-btn ms-btn-ghost" onClick={doShare} disabled={rendering || cfg.items.length === 0}>
              {t("framesWallsTool", "share")}
            </button>
            <div className="ms-res-group" role="group" aria-label="Export resolution">
              {(["1080p", "2k", "4k"] as const).map((r) => (
                <button key={r} type="button" aria-pressed={cfg.resolution === r} onClick={() => update({ resolution: r })}>
                  {r === "1080p" ? "1080p" : r.toUpperCase()}
                </button>
              ))}
            </div>
            <button type="button" className="ms-btn ms-btn-ghost" onClick={goToSettings}>
              Settings
            </button>
            {rendering && <p className="ms-note">{renderMsg ?? "Rendering…"}</p>}
          </div>
          <canvas
            ref={previewRef}
            width={1200}
            height={675}
            tabIndex={0}
            aria-label={t("framesWallsTool", "dragHint")}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onCanvasKeyDown}
          />
          <div className="ms-caption">
            <span>
              {selected ? `${selected.title} · ${Math.round(selected.widthCm)} × ${Math.round(selected.heightCm)} cm · centre ${Math.round(selected.hangCm)} cm` : "No artwork on the wall"}, {wall.label} · {wall.mood}
            </span>
            <span>{t("framesWallsTool", "dragHint")}</span>
          </div>
          {imgError && <p className="ms-error" style={{ marginTop: 10 }}>{imgError}</p>}
          {renderMsg && !rendering && <p className="ms-ok" style={{ marginTop: 10 }}>{renderMsg}</p>}
          {exportError && <p className="ms-error" style={{ marginTop: 10 }}>{exportError}</p>}
        </div>

        <div className="ms-panel" ref={panelRef}>
          <div className="ms-panel-head">
            <h2>{t("framesWallsTool", "step3")}</h2>
            <p>{t("framesWallsTool", "wallsIntro")}</p>
          </div>

          {/* Step 1: choose and add artworks. */}
          <div className="ms-section">
            <h3><span className="ms-step">1</span>{t("framesWallsTool", "step1")}</h3>
            {cfg.items.length > 0 && (
              <div className="ms-chips" role="group" aria-label="Artworks on the wall" style={{ marginBottom: 8 }}>
                {cfg.items.map((item, index) => (
                  <button
                    key={item.key}
                    type="button"
                    className="ms-chip"
                    aria-pressed={selected?.key === item.key}
                    onClick={() => setSelectedKey(item.key)}
                  >
                    {index + 1}. {item.title}
                  </button>
                ))}
              </div>
            )}
            <p className="ms-note" style={{ marginBottom: 6 }}>{t("framesWallsTool", "addArtworkHint")}</p>
            <div className="ms-artlist">
              {artworks.map((art) => (
                <button key={art.id} type="button" className="ms-art" onClick={() => addArtwork(art)} title={`Add “${art.title}” to the wall`}>
                  <span className="ms-thumb" style={{ backgroundColor: art.color }}>
                    {art.imageUrl ? <img src={art.imageUrl} alt="" loading="lazy" /> : <span style={{ backgroundColor: art.accent, width: "100%", height: "100%", display: "block" }} />}
                  </span>
                  <span>
                    <strong>+ {art.title}</strong>
                    <small>{art.year} · {art.dimensions}</small>
                  </span>
                </button>
              ))}
            </div>
            <div style={{ marginTop: 8 }}>
              <LibraryPicker
                media="image"
                allowUpload
                artistName={artistName}
                buttonLabel={t("framesWallsTool", "addFromLibrary")}
                onPick={addLibraryWork}
              />
            </div>
            <div className="ms-field" style={{ marginTop: 10 }}>
              <label htmlFor="ms-arrangement">Quick layout</label>
              <div className="ms-chips" role="group" aria-label="Quick layout">
                {(Object.keys(ARRANGEMENT_LABELS) as Arrangement[]).map((a) => (
                  <button key={a} type="button" className="ms-chip" onClick={() => applyArrangement(a)}>
                    {ARRANGEMENT_LABELS[a]}
                  </button>
                ))}
              </div>
            </div>
            {selected && (
              <div className="ms-actions" style={{ marginTop: 10 }}>
                <button type="button" className="ms-btn ms-btn-ghost" onClick={duplicateSelected}>
                  {t("framesWallsTool", "duplicate")}
                </button>
                <button type="button" className="ms-btn ms-btn-danger" onClick={deleteSelected} disabled={cfg.items.length <= 1}>
                  {t("framesWallsTool", "remove")}
                </button>
              </div>
            )}
          </div>

          {/* Step 2: frame the selected work. */}
          {selected && selectedConfig && (
            <div className="ms-section">
              <h3><span className="ms-step">2</span>{t("framesWallsTool", "step2")} · {selected.title}</h3>
              <div className="ms-profiles" role="group" aria-label="Frame profile">
                {QUICK_PROFILES.map((profile) => (
                  <button
                    key={profile.variant}
                    type="button"
                    className="ms-profile"
                    aria-pressed={selectedConfig.base === profile.variant}
                    onClick={() => applyQuickProfile(profile.variant)}
                  >
                    <span className="ms-swatch" style={{ backgroundColor: profile.swatch }} />
                    {profile.label}
                  </button>
                ))}
              </div>
              <label className="ms-field" style={{ marginTop: 8 }}>
                All frame styles
                <select
                  value={selectedConfig.base}
                  onChange={(e) => applyQuickProfile(e.target.value as FrameVariant)}
                >
                  {(Object.keys(FRAME_VARIANTS) as FrameVariant[]).map((f) => (
                    <option key={f} value={f}>{FRAME_VARIANTS[f].label}</option>
                  ))}
                </select>
              </label>
              <label className="ms-field" style={{ marginTop: 8 }}>
                {t("framesWallsTool", "frameWidth")}: {(selectedConfig.width * 100).toFixed(1)} cm
                <input
                  type="range"
                  min={1}
                  max={20}
                  step={0.5}
                  value={selectedConfig.width * 100}
                  onChange={(e) => patchSelectedFrame({ width: Number(e.target.value) / 100 })}
                />
              </label>
              <label className="ms-field">
                {t("framesWallsTool", "matWidth")}: {Math.round(selectedConfig.matWidth * 100)} cm
                <input
                  type="range"
                  min={0}
                  max={25}
                  step={1}
                  value={selectedConfig.matWidth * 100}
                  onChange={(e) =>
                    patchSelectedFrame({
                      matWidth: Number(e.target.value) / 100,
                      matColor: selectedConfig.matColor || "#f2ead8",
                    })
                  }
                />
              </label>
              {selectedConfig.matWidth > 0 && (
                <div className="ms-row" style={{ alignItems: "end" }}>
                  <div className="ms-chips" role="group" aria-label="Mat colour">
                    {MAT_PRESETS.map((preset) => (
                      <button
                        key={preset.color}
                        type="button"
                        className="ms-chip"
                        aria-pressed={selectedConfig.matColor.toLowerCase() === preset.color}
                        onClick={() => patchSelectedFrame({ matColor: preset.color })}
                      >
                        <span className="ms-swatch" style={{ backgroundColor: preset.color, display: "inline-block", width: 12, height: 12, verticalAlign: -2, marginRight: 5 }} />
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <label className="ms-field">
                    Custom mat colour
                    <input type="color" value={selectedConfig.matColor} onChange={(e) => patchSelectedFrame({ matColor: e.target.value })} />
                  </label>
                </div>
              )}
              <div className="ms-row" style={{ marginTop: 8 }}>
                <label className="ms-field">
                  {t("framesWallsTool", "glass")}
                  <select value={selectedConfig.glass} onChange={(e) => patchSelectedFrame({ glass: e.target.value as Glass })}>
                    <option value="none">No glass</option>
                    <option value="clear">Clear glass, soft sheen</option>
                    <option value="non-reflective">Non-reflective</option>
                    <option value="museum">Museum glass</option>
                  </select>
                </label>
                <label className="ms-check" style={{ alignSelf: "end", paddingBottom: 8 }}>
                  <input type="checkbox" checked={cfg.shadow} onChange={(e) => update({ shadow: e.target.checked })} />
                  {t("framesWallsTool", "dropShadow")}
                </label>
              </div>
              <p className="ms-note" style={{ marginTop: 6 }}>
                Frame changes here apply to this wall and its export. To keep a frame on the artwork itself, save it in the Frames tab.
              </p>
            </div>
          )}

          {/* Step 3: scene, real size and placement. */}
          <div className="ms-section">
            <h3><span className="ms-step">3</span>{t("framesWallsTool", "placeOnWall")}</h3>
            <div className="ms-chips" role="group" aria-label="Filter walls by room" style={{ marginBottom: 8 }}>
              {WALL_CATEGORIES.map((c) => (
                <button key={c.id} type="button" className="ms-chip" aria-pressed={wallFilter === c.id} onClick={() => setWallFilter(c.id)}>
                  {c.label}
                </button>
              ))}
            </div>
            <div className="ms-walls">
              {visibleWalls.map((w) => (
                <button key={w.id} type="button" aria-pressed={cfg.scene === w.id} onClick={() => pickWall(w)}>
                  {w.kind === "photo" && w.file ? <img src={w.file} alt="" loading="lazy" /> : <RoomThumb wall={w} />}
                  <span>{w.label}</span>
                </button>
              ))}
            </div>
            <p className="ms-note" style={{ marginTop: 6 }}>
              Studio rooms are drawn at exact scale (sofa 220 cm, console 160 cm). Wall photos: Unsplash License, scale follows the wall width below.
            </p>
            <label className="ms-field" style={{ marginTop: 10 }}>
              {t("framesWallsTool", "wallWidth")}: {(cfg.wallWidthCm / 100).toFixed(1)} m
              <input
                type="range"
                min={350}
                max={850}
                step={10}
                value={cfg.wallWidthCm}
                onChange={(e) => update({ wallWidthCm: Number(e.target.value) })}
              />
            </label>
          </div>

          {selected && (
            <div className="ms-section">
              <h3>{t("framesWallsTool", "sizeAndPosition")} · {selected.title}</h3>
              <div className="ms-row">
                <label className="ms-field">
                  Width (cm)
                  <input
                    type="number"
                    min={10}
                    max={400}
                    value={Math.round(selected.widthCm)}
                    onChange={(e) => updateItem(selected.key, { widthCm: Math.max(10, Number(e.target.value) || 10) })}
                  />
                </label>
                <label className="ms-field">
                  Height (cm)
                  <input
                    type="number"
                    min={10}
                    max={400}
                    value={Math.round(selected.heightCm)}
                    onChange={(e) => updateItem(selected.key, { heightCm: Math.max(10, Number(e.target.value) || 10) })}
                  />
                </label>
              </div>
              {listedDims && (
                <>
                  <label className="ms-field" style={{ marginTop: 8 }}>
                    {t("framesWallsTool", "scale")}: {scalePct}% · {Math.round(selected.widthCm)} × {Math.round(selected.heightCm)} cm
                    <input
                      type="range"
                      min={30}
                      max={200}
                      step={1}
                      value={scalePct}
                      onChange={(e) => {
                        const pct = Number(e.target.value) / 100;
                        updateItem(selected.key, {
                          widthCm: Math.round(listedDims.w * pct),
                          heightCm: Math.round(listedDims.h * pct),
                        });
                      }}
                    />
                  </label>
                  <p className="ms-note">
                    Listed size {listedDims.w} × {listedDims.h} cm.{" "}
                    <button
                      type="button"
                      className="ms-btn ms-btn-ghost"
                      style={{ padding: "4px 10px", fontSize: 12 }}
                      onClick={() => updateItem(selected.key, { widthCm: listedDims.w, heightCm: listedDims.h })}
                    >
                      {t("framesWallsTool", "useRealSize")}
                    </button>
                  </p>
                </>
              )}
              <label className="ms-field" style={{ marginTop: 8 }}>
                {t("framesWallsTool", "centreHeight")}: {Math.round(selected.hangCm)} cm
                <input
                  type="range"
                  min={80}
                  max={230}
                  value={Math.round(selected.hangCm)}
                  onChange={(e) => updateItem(selected.key, { hangCm: Number(e.target.value) })}
                />
              </label>
              <label className="ms-field">
                Position across the wall: {Math.round((selected.xCm / cfg.wallWidthCm) * 100)}%
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={Math.round((selected.xCm / cfg.wallWidthCm) * 100)}
                  onChange={(e) => updateItem(selected.key, { xCm: (Number(e.target.value) / 100) * cfg.wallWidthCm })}
                />
              </label>
              <div className="ms-actions" style={{ marginTop: 6 }}>
                <button type="button" className="ms-btn ms-btn-ghost" onClick={() => updateItem(selected.key, { hangCm: EYE_LEVEL_CM })}>
                  {t("framesWallsTool", "eyeLevel")}
                </button>
                <button type="button" className="ms-btn ms-btn-ghost" onClick={() => updateItem(selected.key, { xCm: cfg.wallWidthCm / 2 })}>
                  {t("framesWallsTool", "centreOnWall")}
                </button>
              </div>
              <label className="ms-field" style={{ marginTop: 10 }}>
                Spacing for layouts and duplicates: {cfg.spacing} cm
                <input type="range" min={2} max={60} value={cfg.spacing} onChange={(e) => update({ spacing: Number(e.target.value) })} />
              </label>
              <label className="ms-field">
                Perspective tilt: {cfg.tilt}°
                <input type="range" min={-12} max={12} value={cfg.tilt} onChange={(e) => update({ tilt: Number(e.target.value) })} />
              </label>
            </div>
          )}

          <div className="ms-section">
            <h3>Light &amp; shadow</h3>
            <div className="ms-chips" role="group" aria-label="Lighting">
              {(["warm", "cool", "daylight"] as Lighting[]).map((l) => (
                <button key={l} type="button" className="ms-chip" aria-pressed={cfg.lighting === l} onClick={() => update({ lighting: l })}>
                  {l[0].toUpperCase() + l.slice(1)}
                </button>
              ))}
            </div>
            <label className="ms-field" style={{ marginTop: 10 }}>
              Scene brightness: {Math.round(cfg.brightness * 100)}%
              <input type="range" min={60} max={130} value={Math.round(cfg.brightness * 100)} onChange={(e) => update({ brightness: Number(e.target.value) / 100 })} />
            </label>
            {cfg.shadow && (
              <label className="ms-field">
                Shadow strength: {cfg.shadowStrength}%
                <input type="range" min={0} max={100} value={cfg.shadowStrength} onChange={(e) => update({ shadowStrength: Number(e.target.value) })} />
              </label>
            )}
          </div>

          <div className="ms-section">
            <h3>{t("framesWallsTool", "download")}</h3>
            <div className="ms-row">
              <label className="ms-field">
                Resolution
                <select value={cfg.resolution} onChange={(e) => update({ resolution: e.target.value as MockupConfig["resolution"] })}>
                  {Object.entries(RESOLUTIONS).map(([k, v]) => (
                    <option key={k} value={k}>{v.label}</option>
                  ))}
                </select>
              </label>
              <label className="ms-field">
                Format
                <select value={cfg.format} onChange={(e) => update({ format: e.target.value as ExportFormat })}>
                  <option value="png">PNG</option>
                  <option value="jpeg">JPEG</option>
                  <option value="webp">WebP</option>
                </select>
              </label>
            </div>
            <p className="ms-note" style={{ margin: "8px 0" }}>
              The export is drawn fresh at full resolution with the same renderer as the preview, never an upscaled screenshot.
            </p>
            <div className="ms-export">
              <button type="button" className="ms-btn" onClick={doExport} disabled={rendering || cfg.items.length === 0}>
                {rendering ? "Rendering…" : `${t("framesWallsTool", "download")} ${cfg.format.toUpperCase()} · ${RESOLUTIONS[cfg.resolution].label.split(" · ")[0]}`}
              </button>
              <button type="button" className="ms-btn ms-btn-ghost" onClick={doShare} disabled={rendering || cfg.items.length === 0}>
                {t("framesWallsTool", "share")}
              </button>
            </div>
          </div>

          <div className="ms-section">
            <h3>Save this mockup</h3>
            <label className="ms-field">
              Title
              <input
                type="text"
                value={saveTitle}
                placeholder={selected ? `${selected.title}, ${wall.label}` : "My mockup"}
                onChange={(e) => setSaveTitle(e.target.value)}
              />
            </label>
            <div className="ms-export" style={{ marginTop: 8 }}>
              <button type="button" className="ms-btn ms-btn-ghost" onClick={doSave} disabled={saving || cfg.items.length === 0}>
                {saving ? "Saving…" : loadedId ? "Update saved mockup" : "Save mockup"}
              </button>
              {loadedId && (
                <button
                  type="button"
                  className="ms-btn ms-btn-ghost"
                  onClick={() => {
                    setLoadedId(null);
                    setSaveTitle("");
                    setSaveMsg("Editing a new copy, saving will create a new mockup.");
                  }}
                >
                  Save as new
                </button>
              )}
            </div>
            {saveMsg && <p className="ms-ok" style={{ marginTop: 10 }}>{saveMsg}</p>}
          </div>

          <div className="ms-section">
            <h3>Saved mockups</h3>
            {savedLoading ? (
              <p className="ms-note">Loading your saved mockups…</p>
            ) : saved.length === 0 ? (
              <p className="ms-note">Nothing saved yet. Save a mockup above and it will appear here.</p>
            ) : (
              <div className="ms-saved">
                {saved.map((row) => (
                  <div key={row.id} className="ms-saved-item">
                    {renamingId === row.id ? (
                      <>
                        <input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void doRename(row.id);
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          autoFocus
                        />
                        <button type="button" onClick={() => void doRename(row.id)}>Save</button>
                        <button type="button" onClick={() => setRenamingId(null)}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <strong>{row.title}</strong>
                        <button type="button" onClick={() => doLoad(row)}>Load</button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(row.id);
                            setRenameValue(row.title);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmDeleteId === row.id) {
                              setConfirmDeleteId(null);
                              void doDelete(row.id, row.title);
                            } else {
                              setConfirmDeleteId(row.id);
                              window.setTimeout(
                                () => setConfirmDeleteId((current) => (current === row.id ? null : current)),
                                10000,
                              );
                            }
                          }}
                        >
                          {confirmDeleteId === row.id ? "Click again to delete" : "Delete"}
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Miniature of a studio room, drawn by the same room renderer. */
function RoomThumb({ wall }: { wall: WallDef }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const cfg = { wallWidthCm: wall.wallWidthCm } as MockupConfig;
    drawRoomScene(ctx, canvas.width, canvas.height, wall, sceneGeometry(canvas.width, canvas.height, cfg, wall));
  }, [wall]);
  return <canvas ref={ref} width={320} height={200} aria-hidden="true" />;
}
