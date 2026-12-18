// Baked lightmaps (Level 2, Dec 2026): per-layout architectural
// lighting baked offline by scripts/bake_lightmaps_v2.py (radiosity GI + analytic spot/diffuser direct light) into
// public/lightmaps/v2/. The public exhibition view loads them as
// lightMap on channel 0 (the geometry uv: box and plane faces span
// 0..1, so arches, skirting shading and diffuser glow land exactly
// where the bake put them), plus realtime accent spots on artworks.
// The editor stays realtime. Textures load lazily per layout and are
// cached for the session; a missing file simply leaves realtime.

import { SRGBColorSpace, TextureLoader, type Texture } from "three";

export type BakedSurface = "wall" | "floor" | "ceiling" | "partition";

const cache = new Map<string, Texture>();
const loader = typeof window !== "undefined" ? new TextureLoader() : null;

export function bakedLightmap(layout: string, surface: BakedSurface): Texture | null {
  if (!loader) return null;
  const key = surface === "partition" ? "partition" : `${layout}-${surface}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const tex = loader.load(
    `/lightmaps/v2/${key}.jpg`,
    (t) => {
      t.colorSpace = SRGBColorSpace;
      t.channel = 0;
      t.needsUpdate = true;
    },
    undefined,
    () => cache.delete(key),
  );
  tex.channel = 0;
  cache.set(key, tex);
  return tex;
}

// Calibrated against the Artplacer reference captures (17 Dec 2026,
// reel4 measurements): reference plain wall lum ~204, ceiling
// ~164 warm, floor ~90. Sunlight already lands there (wall 207,
// ceiling 176) and keeps its values. Parquet measured wall 222,
// ceiling 219, floor 147: its ceiling was lit like a wall, so it
// gets the deepest cuts. Other generic rooms sit between the two.
export const BAKED_INTENSITY = { wall: 0.8, floor: 0.54, ceiling: 0.52, partition: 0.72 } as const;

const BAKED_INTENSITY_BY_LAYOUT: Record<string, Partial<Record<BakedSurface, number>>> = {
  parquet: { wall: 0.66, floor: 0.18, ceiling: 0.24, partition: 0.58 },
  classique: { wall: 0.7, floor: 0.4, ceiling: 0.36, partition: 0.62 },
  musee: { wall: 0.7, floor: 0.4, ceiling: 0.36, partition: 0.62 },
  halle: { wall: 0.7, floor: 0.4, ceiling: 0.36, partition: 0.62 },
  loft: { wall: 0.7, floor: 0.4, ceiling: 0.36, partition: 0.62 },
  "atrium-blanc": { wall: 0.64, floor: 0.36, ceiling: 0.32, partition: 0.58 },
};

export function bakedIntensity(layout: string, surface: BakedSurface): number {
  // Sunlight walls/ceiling now carry the photographic stucco map
  // (mean albedo below the old procedural map): lift the bake a
  // little so the room keeps its measured cream values.
  if (layout === "sunlight") {
    if (surface === "wall") return 1.05;
    if (surface === "ceiling") return 0.72;
    if (surface === "floor") return 0.3;
    if (surface === "partition") return 0.7;
    return BAKED_INTENSITY[surface];
  }
  return BAKED_INTENSITY_BY_LAYOUT[layout]?.[surface] ?? BAKED_INTENSITY[surface] * 0.9;
}

// Per-exhibition lightmaps (Dec 2026): the occlusion bake of
// lib/exhibition-bake.ts composited over the base lightmaps above,
// registered per room id under the bake keys ("floor", "wall-back",
// "wall-front", "wall-left", "wall-right", "partition"). The scene
// prefers a registered texture for its surface and falls back to
// bakedLightmap when the room has none, so a room whose bake has not
// run yet, or failed, still shows the architectural bake. Registering
// replaces the room's previous set and disposes the textures it
// supersedes, so a rebake after an edit does not leak GPU memory.
const exhibitionLightmaps = new Map<string, Map<string, Texture>>();

export function registerExhibitionLightmaps(roomId: string, map: Partial<Record<string, Texture>>): void {
  const previous = exhibitionLightmaps.get(roomId);
  const next = new Map<string, Texture>();
  for (const [key, texture] of Object.entries(map)) {
    if (texture) next.set(key, texture);
  }
  if (previous) {
    for (const [key, texture] of previous) {
      if (next.get(key) !== texture) texture.dispose();
    }
  }
  if (next.size) {
    exhibitionLightmaps.set(roomId, next);
  } else {
    exhibitionLightmaps.delete(roomId);
  }
}

export function exhibitionLightmap(roomId: string, key: string): Texture | null {
  return exhibitionLightmaps.get(roomId)?.get(key) ?? null;
}

export function clearExhibitionLightmaps(roomId: string): void {
  const previous = exhibitionLightmaps.get(roomId);
  if (!previous) return;
  for (const texture of previous.values()) texture.dispose();
  exhibitionLightmaps.delete(roomId);
}
