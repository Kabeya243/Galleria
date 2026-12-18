// Per-exhibition occlusion bake (client side, Dec 2026).
//
// The offline lightmaps in public/lightmaps/v2/ bake the architecture
// of each layout, but they cannot know where this exhibition put its
// partition walls or hung its artworks. This module bakes that missing
// layer in the browser as grayscale multiplier canvases (white = no
// change, darker = occluded), one per surface:
//
//   floor, wall-back, wall-front, wall-left, wall-right, partition
//
// compositeLightmap() multiplies a multiplier over the offline base
// lightmap jpg, and the result is registered per room through
// lib/gallery-baked.ts (registerExhibitionLightmaps) so the scene can
// prefer it over the plain base bake. hashExhibitionBake() gives the
// cache key: rebake only when the hash changes.
//
// What is baked, per surface:
// - Ambient occlusion from the exhibition's own partition boxes
//   (room.partitionWalls, cloison / suspendu sunlight elements, and
//   generic wall-like elements: partition, column, arch, curtain),
//   with a distance and height falloff, evaluated on a low-res grid
//   (floor: longest side 512 px, scaled by aspect; walls and the
//   shared partition surface: 1024x512).
// - Soft spot shadows of those boxes projected onto the floor along
//   three ceiling spot directions, blurred when composited.
// - A contact shadow on the wall each artwork hangs on: a soft dark
//   rect slightly larger than the work, offset down, strongest at
//   its top edge.
// - Partition base contact shading (and a faint top / side edge
//   shading) on the shared partition surface, plus the dark contact
//   line where a floor-standing partition meets the floor.
//
// Fixed architecture (the Sunlight panels, a layout's screens) is NOT
// re-occluded here: the offline base bake already contains it, and
// baking it again would double-darken. Only what the exhibition added
// or hung is baked.
//
// UV convention: each canvas matches the geometry uv the base bake
// already uses (channel 0, flipY), read as seen from inside the room.
// Floor: canvas top is the back of the room (-z), bottom the front,
// left is -x. Walls: canvas left / right are the viewer's left /
// right facing that wall, top is the ceiling. Partition: canvas left
// to right runs along the partition's length axis, top is its top
// edge; the one shared partition canvas serves every partition (like
// the base partition.jpg), so artwork shadows hung on different
// partitions accumulate on it in normalised partition coordinates.
//
// Everything is plain canvas and math. The grid passes are chunked
// with periodic yields so the UI never freezes; a typical room bakes
// in a few hundred milliseconds, well under the 2.5 s budget.

import { CanvasTexture, SRGBColorSpace } from "three";
import { parseDimensions } from "@/lib/ai-rules";
import type { Artwork } from "@/lib/demo-data";
import { PARTITION_DIMS, partitionDimsOf, sunlightPartitionDimsOf } from "@/lib/editor-params";
import { galleryHangWalls } from "@/lib/gallery-defs";
import { roomLayouts, type GalleryRoom } from "@/lib/rooms";
import { sunlightHangWalls, type HangWallFace } from "@/lib/sunlight-elements";

export type ExhibitionBakeKey =
  | "floor"
  | "wall-back"
  | "wall-front"
  | "wall-left"
  | "wall-right"
  | "partition";

export const EXHIBITION_BAKE_KEYS: ExhibitionBakeKey[] = [
  "floor",
  "wall-back",
  "wall-front",
  "wall-left",
  "wall-right",
  "partition",
];

export type ExhibitionBakeResult = Record<ExhibitionBakeKey, HTMLCanvasElement>;

// Bump when the algorithm changes so cached bakes are invalidated.
const BAKE_VERSION = "exb1";

// AO influence radius in metres. Beyond it a partition no longer
// darkens a surface point in any visible way.
const AO_RADIUS = 2.4;
// Darkest multiplier any single surface point may reach.
const MIN_MULTIPLIER = 0.4;

// Ceiling spot directions as horizontal drift per metre of height.
// A point at height y casts its shadow at p + drift * y on the floor.
// Three slightly different drifts give a soft umbra with penumbra
// once blurred, instead of one hard-edged shadow.
const SPOT_DRIFTS: [number, number][] = [
  [0.24, 0.1],
  [-0.2, 0.14],
  [0.02, -0.26],
];

// ---------------------------------------------------------------------
// Occluder boxes
// ---------------------------------------------------------------------

type Occluder = {
  id: string;
  cx: number;
  cz: number;
  // Unit axis along the box length, and its horizontal normal. For a
  // rotation ry these are (cos ry, -sin ry) and (sin ry, cos ry),
  // the same convention the hang-wall faces use.
  ax: number;
  az: number;
  nx: number;
  nz: number;
  halfLen: number;
  halfThick: number;
  y0: number;
  y1: number;
  // 1 for a solid wall, less for a sheer curtain or an arch opening.
  strength: number;
  floorStanding: boolean;
};

function occluderFromRotation(
  id: string,
  cx: number,
  cz: number,
  rotation: number,
  length: number,
  thickness: number,
  y0: number,
  y1: number,
  strength: number,
): Occluder {
  return {
    id,
    cx,
    cz,
    ax: Math.cos(rotation),
    az: -Math.sin(rotation),
    nx: Math.sin(rotation),
    nz: Math.cos(rotation),
    halfLen: Math.max(0.05, length / 2),
    halfThick: Math.max(0.02, thickness / 2),
    y0,
    y1: Math.max(y0 + 0.1, y1),
    strength,
    floorStanding: y0 < 0.3,
  };
}

// Every partition-like box the exhibition itself placed in the room.
// Hidden elements are not rendered, so they occlude nothing.
function collectOccluders(room: GalleryRoom): Occluder[] {
  const preset = roomLayouts[room.layout];
  const roomHeight = preset.height;
  const occluders: Occluder[] = [];

  // Room settings partition walls: plain floor-standing boxes at the
  // editor's default height and thickness (see PartitionWallMeshes).
  for (const wall of room.partitionWalls) {
    occluders.push(
      occluderFromRotation(
        wall.id,
        wall.x,
        wall.z,
        wall.orientation === "vertical" ? Math.PI / 2 : 0,
        wall.length,
        PARTITION_DIMS.thickness.default,
        0,
        PARTITION_DIMS.height.default,
        1,
      ),
    );
  }

  // Sunlight elements: only the two wall types occlude. A suspendu
  // hangs with its panel base at y0 (1.1 m by default), so light
  // passes under it and its floor occlusion is weaker and softer.
  for (const element of room.sunlightElements) {
    if (element.type !== "cloison" && element.type !== "suspendu") continue;
    const dims = sunlightPartitionDimsOf(element);
    occluders.push(
      occluderFromRotation(
        element.id,
        element.x,
        element.z,
        element.rotation,
        dims.length,
        dims.thickness,
        dims.y0,
        dims.y0 + dims.height,
        1,
      ),
    );
  }

  // Generic Asset Library elements that act as walls.
  for (const element of room.elements) {
    if (element.hidden) continue;
    const scale = element.scale ?? 1;
    if (element.type === "partition") {
      const dims = partitionDimsOf(element);
      const y0 = Math.max(0, element.y || 0);
      occluders.push(
        occluderFromRotation(
          element.id,
          element.x,
          element.z,
          element.rotation,
          dims.length * scale,
          dims.thickness,
          y0,
          y0 + dims.height,
          1,
        ),
      );
    } else if (element.type === "column") {
      occluders.push(
        occluderFromRotation(element.id, element.x, element.z, element.rotation, 0.6 * scale, 0.6 * scale, 0, roomHeight, 0.9),
      );
    } else if (element.type === "arch") {
      // A doorway arch is mostly opening: occlude at half strength.
      occluders.push(
        occluderFromRotation(
          element.id,
          element.x,
          element.z,
          element.rotation,
          Math.max(1, element.length) * scale,
          0.36,
          0,
          Math.min(roomHeight, 3.1 * scale),
          0.55,
        ),
      );
    } else if (element.type === "curtain") {
      // A sheer curtain only dims the light behind it.
      occluders.push(
        occluderFromRotation(
          element.id,
          element.x,
          element.z,
          element.rotation,
          Math.max(0.8, element.length) * scale,
          0.12,
          0,
          Math.min(roomHeight, 3.2 * scale),
          0.35,
        ),
      );
    }
  }

  return occluders;
}

// ---------------------------------------------------------------------
// Chunked yielding
// ---------------------------------------------------------------------

type Yielder = { last: number };

async function maybeYield(state: Yielder): Promise<void> {
  const now = performance.now();
  if (now - state.last < 14) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  state.last = performance.now();
}

// ---------------------------------------------------------------------
// AO grid passes. Each pass multiplies a transmittance field T
// (1 = fully lit) in place; occluders combine multiplicatively so
// overlapping occlusion saturates instead of clipping.
// ---------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// How much a box occludes ambient light, by its height: a 3 m
// partition is the reference, a low arch or a short panel less.
function heightFactor(occluder: Occluder): number {
  return clamp((occluder.y1 - occluder.y0) / 3, 0.4, 1.05);
}

// AO on a vertical surface. The surface is described by a point on it
// (origin, at along = 0), the horizontal axis canvas-left to
// canvas-right, and its inward normal. Canvas column c samples
// along = sMin + (c + 0.5) * ds; canvas row r samples
// y = yBase + (1 - (r + 0.5) / h) * ySpan (canvas top is highest).
async function accumulateWallAO(
  transmittance: Float32Array,
  width: number,
  height: number,
  sMin: number,
  ds: number,
  yBase: number,
  ySpan: number,
  originX: number,
  originZ: number,
  axisX: number,
  axisZ: number,
  normalX: number,
  normalZ: number,
  occluders: Occluder[],
  excludeId: string | null,
  strengthScale: number,
  yielder: Yielder,
): Promise<void> {
  const radius2 = AO_RADIUS * AO_RADIUS;
  for (const occluder of occluders) {
    if (occluder.id === excludeId) continue;
    // Skip a box that sits entirely behind this surface plane.
    const centreDist = (occluder.cx - originX) * normalX + (occluder.cz - originZ) * normalZ;
    const extentNormal =
      Math.abs(occluder.ax * normalX + occluder.az * normalZ) * occluder.halfLen +
      Math.abs(occluder.nx * normalX + occluder.nz * normalZ) * occluder.halfThick;
    if (centreDist + extentNormal < -0.05) continue;

    // Pixel bounding box of the influence area.
    const centreAlong = (occluder.cx - originX) * axisX + (occluder.cz - originZ) * axisZ;
    const extentAlong =
      Math.abs(occluder.ax * axisX + occluder.az * axisZ) * occluder.halfLen +
      Math.abs(occluder.nx * axisX + occluder.nz * axisZ) * occluder.halfThick +
      AO_RADIUS;
    const colMin = clamp(Math.floor((centreAlong - extentAlong - sMin) / ds), 0, width - 1);
    const colMax = clamp(Math.ceil((centreAlong + extentAlong - sMin) / ds), 0, width - 1);
    // Rows whose y is within vertical reach of the box.
    const yReach = 1.8;
    const rowForY = (y: number) => Math.floor((1 - (y - yBase) / ySpan) * height);
    const rowMin = clamp(rowForY(occluder.y1 + yReach), 0, height - 1);
    const rowMax = clamp(rowForY(occluder.y0 - yReach), 0, height - 1);
    if (colMax < colMin || rowMax < rowMin) continue;

    // Box-local coordinates of a surface point, linear in `along`:
    // u = bu + au * along, v = bv + av * along.
    const relX = originX - occluder.cx;
    const relZ = originZ - occluder.cz;
    const bu = relX * occluder.ax + relZ * occluder.az;
    const bv = relX * occluder.nx + relZ * occluder.nz;
    const au = axisX * occluder.ax + axisZ * occluder.az;
    const av = axisX * occluder.nx + axisZ * occluder.nz;
    const baseStrength = 0.34 * occluder.strength * strengthScale * heightFactor(occluder);

    for (let row = rowMin; row <= rowMax; row += 1) {
      if ((row & 15) === 0) await maybeYield(yielder);
      const y = yBase + (1 - (row + 0.5) / height) * ySpan;
      // Vertical overlap: full inside the box height range, decaying
      // above its top and below its base (a hanging wall).
      let vertical = 1;
      if (y > occluder.y1) vertical = Math.exp(-(y - occluder.y1) / 0.75);
      else if (y < occluder.y0) vertical = Math.exp(-(occluder.y0 - y) / 0.75);
      if (vertical < 0.02) continue;
      const rowStrength = baseStrength * vertical;
      const rowOffset = row * width;
      for (let col = colMin; col <= colMax; col += 1) {
        const along = sMin + (col + 0.5) * ds;
        const du = Math.max(Math.abs(bu + au * along) - occluder.halfLen, 0);
        const dv = Math.max(Math.abs(bv + av * along) - occluder.halfThick, 0);
        const dist2 = du * du + dv * dv;
        if (dist2 > radius2) continue;
        const amount = rowStrength * Math.exp(-Math.sqrt(dist2) * 1.45);
        if (amount < 0.004) continue;
        transmittance[rowOffset + col] *= 1 - amount;
      }
    }
  }
}

// AO on the floor. Canvas column c samples x = xMin + (c + 0.5) * dx,
// canvas row r samples z = zMin + (r + 0.5) * dz (canvas top is the
// back of the room, smallest z).
async function accumulateFloorAO(
  transmittance: Float32Array,
  width: number,
  height: number,
  xMin: number,
  dx: number,
  zMin: number,
  dz: number,
  occluders: Occluder[],
  yielder: Yielder,
): Promise<void> {
  const radius2 = AO_RADIUS * AO_RADIUS;
  for (const occluder of occluders) {
    const extentX =
      Math.abs(occluder.ax) * occluder.halfLen + Math.abs(occluder.nx) * occluder.halfThick + AO_RADIUS;
    const extentZ =
      Math.abs(occluder.az) * occluder.halfLen + Math.abs(occluder.nz) * occluder.halfThick + AO_RADIUS;
    const colMin = clamp(Math.floor((occluder.cx - extentX - xMin) / dx), 0, width - 1);
    const colMax = clamp(Math.ceil((occluder.cx + extentX - xMin) / dx), 0, width - 1);
    const rowMin = clamp(Math.floor((occluder.cz - extentZ - zMin) / dz), 0, height - 1);
    const rowMax = clamp(Math.ceil((occluder.cz + extentZ - zMin) / dz), 0, height - 1);
    if (colMax < colMin || rowMax < rowMin) continue;

    // An elevated panel lets light under it: weaker occlusion with a
    // slower falloff than a floor-standing wall.
    const elevated = occluder.y0 >= 0.3;
    const elevationFactor = elevated ? Math.max(0.3, 1 - occluder.y0 / 2.4) : 1;
    const decay = elevated ? 0.9 : 1.35;
    const baseStrength = 0.46 * occluder.strength * heightFactor(occluder) * elevationFactor;

    for (let row = rowMin; row <= rowMax; row += 1) {
      if ((row & 15) === 0) await maybeYield(yielder);
      const z = zMin + (row + 0.5) * dz;
      const relZ = z - occluder.cz;
      const rowOffset = row * width;
      for (let col = colMin; col <= colMax; col += 1) {
        const relX = xMin + (col + 0.5) * dx - occluder.cx;
        const du = Math.max(Math.abs(relX * occluder.ax + relZ * occluder.az) - occluder.halfLen, 0);
        const dv = Math.max(Math.abs(relX * occluder.nx + relZ * occluder.nz) - occluder.halfThick, 0);
        const dist2 = du * du + dv * dv;
        if (dist2 > radius2) continue;
        const amount = baseStrength * Math.exp(-Math.sqrt(dist2) * decay);
        if (amount < 0.004) continue;
        transmittance[rowOffset + col] *= 1 - amount;
      }
    }
  }
}

// ---------------------------------------------------------------------
// Canvas helpers
// ---------------------------------------------------------------------

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Transmittance field to a grayscale multiplier canvas.
function transmittanceCanvas(transmittance: Float32Array, width: number, height: number): HTMLCanvasElement {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(width, height);
  const data = image.data;
  for (let i = 0; i < transmittance.length; i += 1) {
    const gray = Math.round(255 * clamp(transmittance[i], MIN_MULTIPLIER, 1));
    const offset = i * 4;
    data[offset] = gray;
    data[offset + 1] = gray;
    data[offset + 2] = gray;
    data[offset + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// Draw a transparent black shadow layer over a multiplier canvas,
// blurred. Alpha-blending toward black multiplies the result by
// (1 - alpha), which is exactly the darkening a shadow should do.
// Shapes are drawn slightly past the canvas edges by the callers so
// the blur does not fade the shadow at the border.
function compositeShadowLayer(
  target: HTMLCanvasElement,
  layer: HTMLCanvasElement,
  blurPx: number,
): void {
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.filter = blurPx > 0.5 ? `blur(${blurPx.toFixed(1)}px)` : "none";
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}

function fillPolygon(ctx: CanvasRenderingContext2D, points: [number, number][], fill: string): void {
  if (points.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

// Convex hull (monotone chain) of a handful of points.
function convexHull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const point = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

// ---------------------------------------------------------------------
// Artwork contact shadows
// ---------------------------------------------------------------------

type ArtworkShadow = {
  key: ExhibitionBakeKey;
  // Centre on the surface: for room walls, metres along the wall
  // (canvas-left negative) and centre height; for the partition
  // surface, normalised u / v in 0..1 (v from the partition base).
  along: number;
  y: number;
  widthM: number;
  heightM: number;
  // Partition surface only: the face size the work hangs on, so the
  // shadow padding can be sized in metres.
  faceLengthM: number;
  faceHeightM: number;
};

// Real size of a hanging work in metres, from its dimensions string
// and scale. Falls back to a typical 1.0 x 1.25 m work.
function artworkSizeM(artwork: Artwork): { width: number; height: number } {
  const parsed = parseDimensions(artwork.dimensions);
  const scale = artwork.scale && artwork.scale > 0 ? artwork.scale : 1;
  if (!parsed) return { width: 1 * scale, height: 1.25 * scale };
  const toMetres = parsed.unit === "mm" ? 0.001 : parsed.unit === "in" || parsed.unit === '"' ? 0.0254 : 0.01;
  return {
    width: clamp(parsed.width * toMetres * scale, 0.1, 8),
    height: clamp(parsed.height * toMetres * scale, 0.1, 8),
  };
}

const ROOM_WALL_ID = /^(back|front|left|right)(-|$)/;

// Which surface each artwork hangs on, via the room's hang-wall faces
// (the same faces the editor snaps works to). Interior faces win over
// room walls when a work stands near both. Works that hang on no
// face within reach (floating mid-room, sculptures) cast no contact
// shadow.
function collectArtworkShadows(room: GalleryRoom, artworks: Artwork[]): ArtworkShadow[] {
  const preset = roomLayouts[room.layout];
  const floorCenterZ = preset.floorCenterZ;
  const faces: HangWallFace[] =
    room.layout === "sunlight" ? sunlightHangWalls(room.sunlightElements) : galleryHangWalls(room.layout, room.elements);

  const shadows: ArtworkShadow[] = [];
  for (const artwork of artworks) {
    if (artwork.roomId && artwork.roomId !== room.id) continue;
    if (artwork.sculptureUrl) continue;
    const [x, y, z] = artwork.position;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    let best: { face: HangWallFace; dist: number; along: number; score: number } | null = null;
    for (const face of faces) {
      const dist = (x - face.cx) * face.nx + (z - face.cz) * face.nz;
      if (dist < -0.08 || dist > 0.65) continue;
      const along = (x - face.cx) * face.ax + (z - face.cz) * face.az;
      if (Math.abs(along) > face.halfLen + 0.35) continue;
      if (y < face.minY - 0.35 || y > face.maxY + 0.35) continue;
      const score = dist + (ROOM_WALL_ID.test(face.id) ? 0.25 : 0);
      if (!best || score < best.score) best = { face, dist, along, score };
    }
    if (!best) continue;

    const size = artworkSizeM(artwork);
    const wallMatch = ROOM_WALL_ID.exec(best.face.id);
    if (wallMatch) {
      const side = wallMatch[1];
      // Metres along the wall as seen from inside the room, matching
      // the canvas convention in the header.
      const along =
        side === "back" ? x : side === "front" ? -x : side === "left" ? -(z - floorCenterZ) : z - floorCenterZ;
      shadows.push({
        key: `wall-${side}` as ExhibitionBakeKey,
        along,
        y,
        widthM: size.width,
        heightM: size.height,
        faceLengthM: 0,
        faceHeightM: 0,
      });
    } else {
      const faceLength = Math.max(0.2, best.face.halfLen * 2);
      const faceHeight = Math.max(0.2, best.face.maxY - best.face.minY);
      shadows.push({
        key: "partition",
        along: clamp(0.5 + best.along / faceLength, 0, 1),
        y: clamp((y - best.face.minY) / faceHeight, 0, 1),
        widthM: size.width,
        heightM: size.height,
        faceLengthM: faceLength,
        faceHeightM: faceHeight,
      });
    }
  }
  return shadows;
}

// One contact shadow: a soft dark rect a little larger than the work,
// offset down, with the darkening strongest at the top edge and
// fading toward the bottom. The top of the rect stays almost flush
// with the top of the work, so the strong top band hides behind the
// frame instead of peeking above it.
function drawArtworkShadow(
  ctx: CanvasRenderingContext2D,
  centreX: number,
  centreY: number,
  widthPx: number,
  heightPx: number,
  pxPerMetreX: number,
  pxPerMetreY: number,
): void {
  const padX = 0.06 * pxPerMetreX;
  const padBottom = 0.09 * pxPerMetreY;
  const offsetDown = 0.045 * pxPerMetreY;
  const left = centreX - widthPx / 2 - padX;
  const top = centreY - heightPx / 2 + offsetDown - 0.01 * pxPerMetreY;
  const width = widthPx + padX * 2;
  const height = heightPx + padBottom + offsetDown;

  const gradient = ctx.createLinearGradient(0, top, 0, top + height);
  gradient.addColorStop(0, "rgba(0,0,0,0.26)");
  gradient.addColorStop(0.35, "rgba(0,0,0,0.18)");
  gradient.addColorStop(1, "rgba(0,0,0,0.08)");
  ctx.fillStyle = gradient;
  ctx.fillRect(left, top, width, height);

  // Extra contact band along the top edge, fading down over 14 cm.
  const bandHeight = Math.min(height, 0.14 * pxPerMetreY);
  const band = ctx.createLinearGradient(0, top, 0, top + bandHeight);
  band.addColorStop(0, "rgba(0,0,0,0.16)");
  band.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = band;
  ctx.fillRect(left, top, width, bandHeight);
}

// ---------------------------------------------------------------------
// The bake
// ---------------------------------------------------------------------

type WallSurface = {
  key: ExhibitionBakeKey;
  lengthM: number;
  originX: number;
  originZ: number;
  axisX: number;
  axisZ: number;
  normalX: number;
  normalZ: number;
};

export async function bakeExhibitionOcclusion(
  room: GalleryRoom,
  artworks: Artwork[],
): Promise<ExhibitionBakeResult> {
  if (typeof document === "undefined") {
    throw new Error("bakeExhibitionOcclusion is browser only");
  }
  const preset = roomLayouts[room.layout];
  const roomWidth = preset.width;
  const roomDepth = preset.depth;
  const roomHeight = preset.height;
  const floorCenterZ = preset.floorCenterZ;
  const yielder: Yielder = { last: performance.now() };

  const occluders = collectOccluders(room);
  const artworkShadows = collectArtworkShadows(room, artworks);
  const faces: HangWallFace[] =
    room.layout === "sunlight" ? sunlightHangWalls(room.sunlightElements) : galleryHangWalls(room.layout, room.elements);
  const facePlane = (id: string) => faces.find((face) => face.id === id);

  // Room wall surfaces. The plane position comes from the layout's
  // own hang face when it has one (some rooms sit inside their preset
  // box), the length and height from the preset, which is what the
  // wall geometry and its uv span.
  const backZ = facePlane("back")?.cz ?? floorCenterZ - roomDepth / 2;
  const frontZ = facePlane("front")?.cz ?? floorCenterZ + roomDepth / 2;
  const leftX = facePlane("left")?.cx ?? -roomWidth / 2;
  const rightX = facePlane("right")?.cx ?? roomWidth / 2;
  const walls: WallSurface[] = [
    { key: "wall-back", lengthM: roomWidth, originX: 0, originZ: backZ, axisX: 1, axisZ: 0, normalX: 0, normalZ: 1 },
    { key: "wall-front", lengthM: roomWidth, originX: 0, originZ: frontZ, axisX: -1, axisZ: 0, normalX: 0, normalZ: -1 },
    { key: "wall-left", lengthM: roomDepth, originX: leftX, originZ: floorCenterZ, axisX: 0, axisZ: -1, normalX: 1, normalZ: 0 },
    { key: "wall-right", lengthM: roomDepth, originX: rightX, originZ: floorCenterZ, axisX: 0, axisZ: 1, normalX: -1, normalZ: 0 },
  ];

  const result = {} as ExhibitionBakeResult;

  // --- Floor ---------------------------------------------------------
  {
    const aspect = roomWidth / roomDepth;
    const width = aspect >= 1 ? 512 : Math.max(128, Math.round(512 * aspect));
    const height = aspect >= 1 ? Math.max(128, Math.round(512 / aspect)) : 512;
    const xMin = -roomWidth / 2;
    const zMin = floorCenterZ - roomDepth / 2;
    const dx = roomWidth / width;
    const dz = roomDepth / height;
    const transmittance = new Float32Array(width * height).fill(1);
    await accumulateFloorAO(transmittance, width, height, xMin, dx, zMin, dz, occluders, yielder);
    const canvas = transmittanceCanvas(transmittance, width, height);

    const toPx = (x: number, z: number): [number, number] => [((x - xMin) / roomWidth) * width, ((z - zMin) / roomDepth) * height];
    const cornersOf = (occluder: Occluder, grow: number, driftX: number, driftZ: number, atY: number): [number, number][] =>
      ([-1, 1] as const).flatMap((signA) =>
        ([-1, 1] as const).map((signN): [number, number] => {
          const x =
            occluder.cx +
            occluder.ax * signA * (occluder.halfLen + grow) +
            occluder.nx * signN * (occluder.halfThick + grow) +
            driftX * atY;
          const z =
            occluder.cz +
            occluder.az * signA * (occluder.halfLen + grow) +
            occluder.nz * signN * (occluder.halfThick + grow) +
            driftZ * atY;
          return toPx(x, z);
        }),
      );

    // Spot shadows: project the box (base and top corners) along each
    // ceiling spot drift and fill the hull, softly.
    const spotLayer = makeCanvas(width, height);
    const spotCtx = spotLayer.getContext("2d");
    if (spotCtx) {
      for (const occluder of occluders) {
        const alpha = 0.11 * occluder.strength * (occluder.floorStanding ? 1 : 1.15);
        for (const [driftX, driftZ] of SPOT_DRIFTS) {
          const hull = convexHull([
            ...cornersOf(occluder, 0, driftX, driftZ, occluder.y0),
            ...cornersOf(occluder, 0, driftX, driftZ, occluder.y1),
          ]);
          fillPolygon(spotCtx, hull, `rgba(0,0,0,${alpha.toFixed(3)})`);
        }
      }
    }
    const pxPerMetre = width / roomWidth;
    compositeShadowLayer(canvas, spotLayer, clamp(0.22 * pxPerMetre, 3, 12));
    await maybeYield(yielder);

    // Base contact line where a floor-standing partition meets the
    // floor: its footprint, grown a little, blurred tightly.
    const contactLayer = makeCanvas(width, height);
    const contactCtx = contactLayer.getContext("2d");
    if (contactCtx) {
      for (const occluder of occluders) {
        if (!occluder.floorStanding) continue;
        fillPolygon(
          contactCtx,
          cornersOf(occluder, 0.07, 0, 0, 0),
          `rgba(0,0,0,${(0.3 * occluder.strength).toFixed(3)})`,
        );
      }
    }
    compositeShadowLayer(canvas, contactLayer, clamp(0.05 * pxPerMetre, 1.5, 5));
    result.floor = canvas;
    await maybeYield(yielder);
  }

  // --- Room walls ------------------------------------------------------
  for (const wall of walls) {
    const width = 1024;
    const height = 512;
    const transmittance = new Float32Array(width * height).fill(1);
    await accumulateWallAO(
      transmittance,
      width,
      height,
      -wall.lengthM / 2,
      wall.lengthM / width,
      0,
      roomHeight,
      wall.originX,
      wall.originZ,
      wall.axisX,
      wall.axisZ,
      wall.normalX,
      wall.normalZ,
      occluders,
      null,
      1,
      yielder,
    );
    const canvas = transmittanceCanvas(transmittance, width, height);

    const shadows = artworkShadows.filter((shadow) => shadow.key === wall.key);
    if (shadows.length) {
      const layer = makeCanvas(width, height);
      const ctx = layer.getContext("2d");
      if (ctx) {
        const pxPerMetreX = width / wall.lengthM;
        const pxPerMetreY = height / roomHeight;
        for (const shadow of shadows) {
          drawArtworkShadow(
            ctx,
            (shadow.along / wall.lengthM + 0.5) * width,
            (1 - shadow.y / roomHeight) * height,
            shadow.widthM * pxPerMetreX,
            shadow.heightM * pxPerMetreY,
            pxPerMetreX,
            pxPerMetreY,
          );
        }
      }
      compositeShadowLayer(canvas, layer, clamp(0.035 * (width / wall.lengthM), 2, 6));
    }
    result[wall.key] = canvas;
    await maybeYield(yielder);
  }

  // --- Shared partition surface ----------------------------------------
  {
    const width = 1024;
    const height = 512;
    // A representative partition frames the normalised surface: the
    // first floor-standing one, else any occluder, else defaults that
    // match a fixed panel (3 m long, 3 m high, on the floor).
    const reference =
      occluders.find((occluder) => occluder.floorStanding && occluder.strength >= 1) ?? occluders[0] ?? null;
    const refLength = reference ? reference.halfLen * 2 : 3;
    const refHeight = reference ? reference.y1 - reference.y0 : 3;
    const refY0 = reference ? reference.y0 : 0;
    const refFloorStanding = reference ? reference.floorStanding : true;

    const transmittance = new Float32Array(width * height).fill(1);
    if (reference) {
      // AO from the other partitions onto both faces of the reference,
      // at reduced strength each: the shared canvas shows on every
      // partition, so a one-sided neighbour must not print at full
      // strength on the far face too. Canvas s runs along the length
      // axis; on the far face the box uv mirrors it, hence axis -a.
      const faceOffset = reference.halfThick + 0.01;
      await accumulateWallAO(
        transmittance,
        width,
        height,
        -refLength / 2,
        refLength / width,
        refY0,
        refHeight,
        reference.cx + reference.nx * faceOffset,
        reference.cz + reference.nz * faceOffset,
        reference.ax,
        reference.az,
        reference.nx,
        reference.nz,
        occluders,
        reference.id,
        0.7,
        yielder,
      );
      await accumulateWallAO(
        transmittance,
        width,
        height,
        -refLength / 2,
        refLength / width,
        refY0,
        refHeight,
        reference.cx - reference.nx * faceOffset,
        reference.cz - reference.nz * faceOffset,
        -reference.ax,
        -reference.az,
        -reference.nx,
        -reference.nz,
        occluders,
        reference.id,
        0.7,
        yielder,
      );
    }
    const canvas = transmittanceCanvas(transmittance, width, height);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      // Artwork contact shadows in normalised partition coordinates.
      const shadows = artworkShadows.filter((shadow) => shadow.key === "partition");
      if (shadows.length) {
        const layer = makeCanvas(width, height);
        const layerCtx = layer.getContext("2d");
        if (layerCtx) {
          for (const shadow of shadows) {
            const pxPerMetreX = width / Math.max(0.2, shadow.faceLengthM);
            const pxPerMetreY = height / Math.max(0.2, shadow.faceHeightM);
            drawArtworkShadow(
              layerCtx,
              shadow.along * width,
              (1 - shadow.y) * height,
              shadow.widthM * pxPerMetreX,
              shadow.heightM * pxPerMetreY,
              pxPerMetreX,
              pxPerMetreY,
            );
          }
        }
        compositeShadowLayer(canvas, layer, 4);
      }

      // Base contact shading, plus faint top and side edges. The
      // gradients are soft by construction, so no blur pass. A
      // hanging reference panel gets a much weaker base band, since
      // no floor meets it.
      const pxPerMetreY = height / refHeight;
      const baseAlpha = refFloorStanding ? 0.3 : 0.12;
      const baseBand = Math.min(height * 0.4, 0.45 * pxPerMetreY);
      const baseGradient = ctx.createLinearGradient(0, height, 0, height - baseBand);
      baseGradient.addColorStop(0, `rgba(0,0,0,${baseAlpha})`);
      baseGradient.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = baseGradient;
      ctx.fillRect(0, height - baseBand, width, baseBand);

      const topBand = Math.min(height * 0.25, 0.25 * pxPerMetreY);
      const topGradient = ctx.createLinearGradient(0, 0, 0, topBand);
      topGradient.addColorStop(0, "rgba(0,0,0,0.1)");
      topGradient.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = topGradient;
      ctx.fillRect(0, 0, width, topBand);

      const sideBand = Math.min(width * 0.1, 0.18 * (width / refLength));
      for (const side of [0, 1] as const) {
        const x0 = side === 0 ? 0 : width;
        const x1 = side === 0 ? sideBand : width - sideBand;
        const sideGradient = ctx.createLinearGradient(x0, 0, x1, 0);
        sideGradient.addColorStop(0, "rgba(0,0,0,0.12)");
        sideGradient.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = sideGradient;
        ctx.fillRect(Math.min(x0, x1), 0, sideBand, height);
      }
    }
    result.partition = canvas;
  }

  return result;
}

// ---------------------------------------------------------------------
// Compositing over the offline base lightmap
// ---------------------------------------------------------------------

// Load the base lightmap jpg, multiply the occlusion canvas over it,
// and return a ready lightMap texture (sRGB, channel 0, like
// bakedLightmap). If the base image cannot load, the multiplier over
// white is returned instead: as a lightMap it still applies the
// occlusion, it just lacks the architectural bake underneath.
export async function compositeLightmap(
  baseImageUrl: string,
  multiplierCanvas: HTMLCanvasElement,
): Promise<CanvasTexture> {
  if (typeof document === "undefined") {
    throw new Error("compositeLightmap is browser only");
  }
  const image = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = baseImageUrl;
  });

  const width = image?.naturalWidth || multiplierCanvas.width;
  const height = image?.naturalHeight || multiplierCanvas.height;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    if (image) {
      ctx.drawImage(image, 0, 0, width, height);
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(multiplierCanvas, 0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.channel = 0;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// ---------------------------------------------------------------------
// Cache key
// ---------------------------------------------------------------------

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// Stable hash of everything the bake reads: the layout, the placed
// partitions and wall-like elements, and the hanging artworks of this
// room. Order-insensitive (sorted by id) and rounded to the
// millimetre, so a re-save or a sub-millimetre nudge does not rebake,
// while any real move, resize or rehang does.
export function hashExhibitionBake(room: GalleryRoom, artworks: Artwork[]): string {
  const parts: string[] = [BAKE_VERSION, room.layout];

  const partitions = [...room.partitionWalls].sort((a, b) => a.id.localeCompare(b.id));
  for (const wall of partitions) {
    parts.push(`pw:${wall.id}:${round3(wall.x)},${round3(wall.z)},${round3(wall.length)},${wall.orientation},${wall.shape ?? ""}`);
  }

  const sunlight = room.sunlightElements
    .filter((element) => element.type === "cloison" || element.type === "suspendu")
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const element of sunlight) {
    parts.push(
      `se:${element.id}:${element.type}:${round3(element.x)},${round3(element.z)},${round3(element.rotation)},${element.length ?? ""},${element.height ?? ""},${element.thickness ?? ""}`,
    );
  }

  const elements = room.elements
    .filter(
      (element) =>
        element.type === "partition" || element.type === "column" || element.type === "arch" || element.type === "curtain",
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const element of elements) {
    parts.push(
      `el:${element.id}:${element.type}:${round3(element.x)},${round3(element.y)},${round3(element.z)},${round3(element.rotation)},${round3(element.scale ?? 1)},${element.length},${element.height ?? ""},${element.thickness ?? ""},${element.hidden ? 1 : 0}`,
    );
  }

  const hanging = artworks
    .filter((artwork) => (!artwork.roomId || artwork.roomId === room.id) && !artwork.sculptureUrl)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const artwork of hanging) {
    parts.push(
      `aw:${artwork.id}:${round3(artwork.position[0])},${round3(artwork.position[1])},${round3(artwork.position[2])},${round3(artwork.rotation)},${artwork.dimensions},${round3(artwork.scale ?? 1)}`,
    );
  }

  const joined = parts.join("|");
  // FNV-1a 32-bit, plus the input length to make collisions between
  // different-sized exhibitions practically impossible.
  let hash = 0x811c9dc5;
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${BAKE_VERSION}-${(hash >>> 0).toString(16).padStart(8, "0")}-${joined.length.toString(36)}`;
}
