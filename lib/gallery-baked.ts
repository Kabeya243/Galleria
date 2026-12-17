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

export const BAKED_INTENSITY = { wall: 1.38, floor: 1.0, ceiling: 1.18, partition: 1.28 } as const;
