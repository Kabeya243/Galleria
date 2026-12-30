"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import LibraryPicker, {
  fetchLibraryWorks,
  uploadAndRegisterLibraryWork,
  type LibraryPickerWork,
} from "@/components/library-picker";

// Photography Lab: a non-destructive artwork photo editor. The original
// image is never overwritten — every edit is a setting, stored in state (and
// optionally saved via /api/saved-work), and applied to a canvas at export
// time. All rendering is plain Canvas 2D, no libraries.

type CropRect = { x: number; y: number; w: number; h: number }; // normalized 0..1

type EditSettings = {
  exposure: number; // -2..2 stops
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  temperature: number; // -100..100 (cool .. warm)
  tint: number; // -100..100 (green .. magenta)
  sharpen: number; // 0..100
  rotate: number; // -45..45 degrees (straighten)
  skewX: number; // -30..30 degrees (perspective, horizontal)
  skewY: number; // -30..30 degrees (perspective, vertical)
  cleanBg: number; // 0..100 strength
  cleanThreshold: number; // 200..255 luminance
  crop: CropRect | null; // null = whole image
};

const DEFAULT_SETTINGS: EditSettings = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  highlights: 0,
  shadows: 0,
  temperature: 0,
  tint: 0,
  sharpen: 0,
  rotate: 0,
  skewX: 0,
  skewY: 0,
  cleanBg: 0,
  cleanThreshold: 240,
  crop: null,
};

const ASPECTS: { label: string; ratio: number | null }[] = [
  { label: "Free", ratio: null },
  { label: "4:5", ratio: 4 / 5 },
  { label: "1:1", ratio: 1 },
  { label: "3:2", ratio: 3 / 2 },
  { label: "16:9", ratio: 16 / 9 },
];

// One-tap starting points (maquette chips). A preset only writes the
// light/colour settings below: crop, rotate and skew are never touched,
// and every slider stays editable afterwards.
const PRESETS: { label: string; values: Partial<EditSettings> }[] = [
  {
    label: "Catalogue",
    values: { exposure: 0.15, brightness: 10, contrast: 12, saturation: 6, highlights: -8, shadows: 8, temperature: 4, tint: 0, sharpen: 30, cleanBg: 40, cleanThreshold: 240 },
  },
  {
    label: "Gallery",
    values: { exposure: 0.1, brightness: 6, contrast: 8, saturation: 4, highlights: -12, shadows: 10, temperature: 0, tint: 0, sharpen: 20, cleanBg: 70, cleanThreshold: 235 },
  },
  {
    label: "Soft",
    values: { exposure: 0.05, brightness: 6, contrast: -8, saturation: -4, highlights: -15, shadows: 18, temperature: 6, tint: 0, sharpen: 8, cleanBg: 25, cleanThreshold: 242 },
  },
  {
    label: "Deep blacks",
    values: { exposure: 0, brightness: -4, contrast: 28, saturation: 10, highlights: 5, shadows: -25, temperature: 2, tint: 0, sharpen: 25, cleanBg: 30, cleanThreshold: 240 },
  },
];

const PREVIEW_MAX = 1100; // long edge of the preview canvas, px
const EXPORT_MAX = 4096; // long edge cap at export, px

type Source =
  | { kind: "artwork"; artworkId: string; title: string; url: string }
  | { kind: "upload"; title: string; url: string };

type SavedEdit = {
  id: string;
  title: string;
  data: Record<string, unknown>;
  artworkId: string | null;
  updatedAt: string;
};

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

function isDefault(s: EditSettings) {
  return (
    s.exposure === 0 &&
    s.brightness === 0 &&
    s.contrast === 0 &&
    s.saturation === 0 &&
    s.highlights === 0 &&
    s.shadows === 0 &&
    s.temperature === 0 &&
    s.tint === 0 &&
    s.sharpen === 0 &&
    s.rotate === 0 &&
    s.skewX === 0 &&
    s.skewY === 0 &&
    s.cleanBg === 0 &&
    s.crop === null
  );
}

// Scale that keeps a rotated / skewed image covering the whole canvas, so no
// paper-coloured corners show. Conservative: treats skew as extra rotation.
function coverScale(rotDeg: number, skewXDeg: number, skewYDeg: number, w: number, h: number) {
  const a = ((Math.abs(rotDeg) + Math.abs(skewXDeg) + Math.abs(skewYDeg)) * Math.PI) / 180;
  if (a <= 0.001) return 1;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return Math.max(w / (w * cos + h * sin), h / (w * sin + h * cos));
}

function settingsChanged(s: EditSettings) {
  return (
    s.exposure !== 0 ||
    s.brightness !== 0 ||
    s.contrast !== 0 ||
    s.saturation !== 0 ||
    s.highlights !== 0 ||
    s.shadows !== 0 ||
    s.temperature !== 0 ||
    s.tint !== 0 ||
    s.sharpen !== 0 ||
    s.cleanBg !== 0
  );
}

// Pixel-level adjustments, applied in place on an ImageData.
function applyPixelAdjustments(data: Uint8ClampedArray, s: EditSettings) {
  const exposureFactor = Math.pow(2, s.exposure);
  const brightAdd = s.brightness * 0.64; // -100..100 -> -64..64
  const c = s.contrast * 2.55; // -255..255
  const contrastFactor = (259 * (c + 255)) / (255 * (259 - c));
  const sat = s.saturation / 100;
  const tempR = s.temperature * 0.6;
  const tempB = -s.temperature * 0.6;
  const tintR = s.tint * 0.35;
  const tintG = -s.tint * 0.3;
  const tintB = s.tint * 0.35;
  const hi = s.highlights / 100;
  const sh = s.shadows / 100;
  const clean = s.cleanBg / 100;
  const threshold = s.cleanThreshold;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];

    // Exposure + brightness + contrast
    r = (r * exposureFactor + brightAdd - 128) * contrastFactor + 128;
    g = (g * exposureFactor + brightAdd - 128) * contrastFactor + 128;
    b = (b * exposureFactor + brightAdd - 128) * contrastFactor + 128;

    // White balance: temperature shifts red/blue, tint shifts green/magenta
    r += tempR + tintR;
    g += tintG;
    b += tempB + tintB;

    // Saturation: lerp toward luminance
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = lum + (r - lum) * (1 + sat);
    g = lum + (g - lum) * (1 + sat);
    b = lum + (b - lum) * (1 + sat);

    // Highlights / shadows: gentle tone shaping around mid-grey
    const t = clamp(lum / 255, 0, 1);
    const tone = t > 0.5 ? 1 + hi * (t - 0.5) : 1 + sh * (0.5 - t);
    r *= tone;
    g *= tone;
    b *= tone;

    // Clean background: near-white pixels drift to pure white. Only pixels
    // brighter than the threshold are touched, and only in proportion to
    // how far above it they sit.
    if (clean > 0) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (l > threshold) {
        const w = clean * clamp((l - threshold) / (255 - threshold), 0, 1);
        r += (255 - r) * w;
        g += (255 - g) * w;
        b += (255 - b) * w;
      }
    }

    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
}

// Modest 3x3 sharpening convolution. `amount` 0..1.
function applySharpen(imageData: ImageData, amount: number) {
  const { width: w, height: h, data } = imageData;
  const src = new Uint8ClampedArray(data);
  const a = amount * 0.5;
  const center = 1 + 4 * a;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const v =
          center * src[i + ch] -
          a *
            (src[i - 4 + ch] +
              src[i + 4 + ch] +
              src[i - w * 4 + ch] +
              src[i + w * 4 + ch]);
        data[i + ch] = v;
      }
    }
  }
}

// Draw the (possibly cropped, rotated, skewed, adjusted) image onto a canvas
// of `outW` x `outH`. `applyCrop` false renders the whole source — used for
// the crop editor and the before/after original.
function renderImage(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  s: EditSettings,
  outW: number,
  outH: number,
  applyCrop: boolean,
  original: boolean,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = Math.max(1, Math.round(outW));
  canvas.height = Math.max(1, Math.round(outH));

  // Fill with the gallery paper colour so rotated corners read as paper.
  ctx.fillStyle = "#fdfdfc";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const crop = applyCrop && s.crop ? s.crop : { x: 0, y: 0, w: 1, h: 1 };
  const sx = crop.x * img.naturalWidth;
  const sy = crop.y * img.naturalHeight;
  const sw = crop.w * img.naturalWidth;
  const sh = crop.h * img.naturalHeight;

  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (!original) {
    const rot = (s.rotate * Math.PI) / 180;
    ctx.rotate(rot);
    ctx.transform(1, Math.tan((s.skewY * Math.PI) / 180), Math.tan((s.skewX * Math.PI) / 180), 1, 0, 0);
    const cover = coverScale(s.rotate, s.skewX, s.skewY, canvas.width, canvas.height);
    ctx.scale(cover, cover);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, sw, sh, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
  ctx.restore();

  if (!original && (settingsChanged(s) || s.sharpen > 0)) {
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    if (settingsChanged(s)) applyPixelAdjustments(imageData.data, s);
    if (s.sharpen > 0) applySharpen(imageData, s.sharpen / 100);
    ctx.putImageData(imageData, 0, 0);
  }
}

function parseSavedSettings(data: Record<string, unknown>): EditSettings | null {
  const raw = data.settings;
  if (!raw || typeof raw !== "object") return null;
  const merged = { ...DEFAULT_SETTINGS, ...(raw as Partial<EditSettings>) };
  // Guard the crop shape — a bad saved value must never break the editor.
  if (merged.crop) {
    const c = merged.crop as CropRect;
    if (
      typeof c.x !== "number" ||
      typeof c.y !== "number" ||
      typeof c.w !== "number" ||
      typeof c.h !== "number" ||
      c.w <= 0 ||
      c.h <= 0
    ) {
      merged.crop = null;
    }
  }
  return merged;
}

export default function PhotographyLab({
  artworks,
  initialArtworkId,
}: {
  artworks: { id: string; title: string; medium: string; year: string; imageUrl: string }[];
  // Deep-link context: open with this artwork
  // already loaded instead of waiting for the user to pick it.
  initialArtworkId?: string;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [settings, setSettings] = useState<EditSettings>(DEFAULT_SETTINGS);
  const [mode, setMode] = useState<"edit" | "crop">("edit");
  const [showOriginal, setShowOriginal] = useState(false);
  // Before/after comparison: the original renders on its own canvas,
  // clipped to the left of this split (percent). Dragging the handle
  // moves the split; the edited photo stays underneath on the right.
  const [split, setSplit] = useState(50);
  const [detecting, setDetecting] = useState(false);
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<"png" | "jpeg" | "webp">("png");
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Works picked from the library (or registered from a local upload)
  // join the select list, so a library-only work can be reopened here
  // without going through the picker again.
  const [libraryArtworks, setLibraryArtworks] = useState<
    { id: string; title: string; medium: string; year: string; imageUrl: string }[]
  >([]);
  const [registerNote, setRegisterNote] = useState<string | null>(null);
  const allArtworks = useMemo(() => {
    const seen = new Set<string>();
    return [...libraryArtworks, ...artworks].filter((a) => {
      if (seen.has(a.id) || seen.has(a.imageUrl)) return false;
      seen.add(a.id);
      seen.add(a.imageUrl);
      return true;
    });
  }, [libraryArtworks, artworks]);

  const [saved, setSaved] = useState<SavedEdit[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // Two-step inline confirm for deleting a saved edit (same pattern as
  // the exhibitions list): first click arms, second confirms, auto-disarms.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const splitDragRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{ handle: string; startX: number; startY: number; crop: CropRect } | null>(null);

  // ---- source loading -------------------------------------------------
  const loadSource = useCallback((next: Source) => {
    setLoadingImage(true);
    setImgError(null);
    setDetectNote(null);
    setExportNote(null);
    const image = new Image();
    image.onload = () => {
      setImg(image);
      setLoadingImage(false);
      setSource(next);
    };
    image.onerror = () => {
      setImg(null);
      setLoadingImage(false);
      setImgError("That image could not be opened. Try another artwork or upload a file.");
    };
    image.src = next.url;
  }, []);

  const pickArtwork = useCallback(
    (artworkId: string) => {
      const art = allArtworks.find((a) => a.id === artworkId);
      if (!art) return;
      setSettings(DEFAULT_SETTINGS);
      setMode("edit");
      loadSource({ kind: "artwork", artworkId: art.id, title: art.title, url: art.imageUrl });
    },
    [allArtworks, loadSource],
  );

  const pickLibraryWork = useCallback(
    (work: LibraryPickerWork) => {
      if (!work.imageUrl) return;
      setLibraryArtworks((current) => [
        { id: work.id, title: work.title, medium: work.medium, year: work.year, imageUrl: work.imageUrl as string },
        ...current.filter((a) => a.id !== work.id),
      ]);
      setRegisterNote(null);
      setSettings(DEFAULT_SETTINGS);
      setMode("edit");
      loadSource({ kind: "artwork", artworkId: work.id, title: work.title, url: work.imageUrl });
    },
    [loadSource],
  );

  const onUploadFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        setImgError("Please choose an image file (JPG, PNG or WebP).");
        return;
      }
      const title = file.name.replace(/\.[^.]+$/, "");
      const reader = new FileReader();
      reader.onload = () => {
        setSettings(DEFAULT_SETTINGS);
        setMode("edit");
        loadSource({ kind: "upload", title, url: String(reader.result) });
      };
      reader.onerror = () => setImgError("That file could not be read.");
      reader.readAsDataURL(file);
      // Register the upload in the library in the background, so the
      // work is available in every other tool. The local edit above
      // never waits for this: if registering fails, the photo stays
      // open here and the note below says plainly that it was not
      // added to the library.
      setRegisterNote("Adding this photo to your library…");
      void uploadAndRegisterLibraryWork(file, { title })
        .then((work) => {
          if (work.imageUrl) {
            setLibraryArtworks((current) => [
              { id: work.id, title: work.title, medium: work.medium, year: work.year, imageUrl: work.imageUrl as string },
              ...current.filter((a) => a.id !== work.id),
            ]);
          }
          setRegisterNote(`“${work.title}” was added to your library. You can keep editing it here.`);
        })
        .catch((error: unknown) => {
          setRegisterNote(
            `You can keep editing this photo here, but it could not be added to your library: ${
              error instanceof Error ? error.message : "the upload failed."
            }`,
          );
        });
    },
    [loadSource],
  );

  // Deep-link preselection: open with the linked artwork already loaded.
  useEffect(() => {
    if (initialArtworkId) pickArtwork(initialArtworkId);
    // Run once on mount — the linked artwork is the starting point, and
    // the user is free to pick another work afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- preview rendering ----------------------------------------------
  const previewSize = img
    ? (() => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const crop = mode === "edit" && settings.crop ? settings.crop : null;
        const cw = crop ? crop.w * w : w;
        const ch = crop ? crop.h * h : h;
        const scale = Math.min(1, PREVIEW_MAX / Math.max(cw, ch));
        return { w: Math.max(1, Math.round(cw * scale)), h: Math.max(1, Math.round(ch * scale)) };
      })()
    : { w: 0, h: 0 };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !img) return;
    // In crop mode the preview shows the whole image so the rectangle can
    // be placed; in edit mode it shows the cropped result.
    const applyCrop = mode === "edit";
    renderImage(canvas, img, settings, previewSize.w, previewSize.h, applyCrop, showOriginal);
    const originalCanvas = originalCanvasRef.current;
    if (originalCanvas && mode === "edit" && !showOriginal) {
      // Same crop framing as the edit, no adjustments: an honest before.
      renderImage(originalCanvas, img, settings, previewSize.w, previewSize.h, true, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, settings, mode, showOriginal, previewSize.w, previewSize.h]);

  // ---- edge detection ---------------------------------------------------
  const detectEdges = useCallback(() => {
    if (!img) return;
    setDetecting(true);
    setDetectNote(null);
    // Run on the next frame so the "Detecting…" state paints first.
    requestAnimationFrame(() => {
      try {
        const maxSide = 600;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const ctx = off.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        // Background = near-white and low saturation; everything else counts
        // as artwork. A row/column is "content" when >8% of its pixels are
        // non-background — tolerant of dust and uneven light.
        const isBg = (i: number) => {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          return lum > 228 && sat < 28;
        };
        const colContent = (x: number) => {
          let hits = 0;
          for (let y = 0; y < h; y++) if (!isBg((y * w + x) * 4)) hits++;
          return hits / h > 0.08;
        };
        const rowContent = (y: number) => {
          let hits = 0;
          for (let x = 0; x < w; x++) if (!isBg((y * w + x) * 4)) hits++;
          return hits / w > 0.08;
        };
        let left = 0;
        while (left < w - 1 && !colContent(left)) left++;
        let right = w - 1;
        while (right > 0 && !colContent(right)) right--;
        let top = 0;
        while (top < h - 1 && !rowContent(top)) top++;
        let bottom = h - 1;
        while (bottom > 0 && !rowContent(bottom)) bottom--;
        const margin = 0.01;
        const rect: CropRect = {
          x: clamp(left / w - margin, 0, 0.9),
          y: clamp(top / h - margin, 0, 0.9),
          w: clamp((right - left) / w + margin * 2, 0.05, 1),
          h: clamp((bottom - top) / h + margin * 2, 0.05, 1),
        };
        rect.w = clamp(rect.w, 0.05, 1 - rect.x);
        rect.h = clamp(rect.h, 0.05, 1 - rect.y);
        const coverage = rect.w * rect.h;
        if (coverage > 0.95 || coverage < 0.05) {
          setDetectNote(
            "No clear edge found. The photo may already fill the frame, or the background is not light enough for detection. Adjust the crop by hand.",
          );
        } else {
          setSettings((s) => ({ ...s, crop: rect }));
          setMode("crop");
          setDetectNote(
            "Edges detected. This is an estimate. Drag the rectangle to adjust it, then switch back to Edit to see the result.",
          );
        }
      } catch {
        setDetectNote("Edge detection failed on this image. Adjust the crop by hand.");
      } finally {
        setDetecting(false);
      }
    });
  }, [img]);

  // ---- crop overlay dragging -------------------------------------------
  const onCropPointerDown = (e: React.PointerEvent<HTMLElement>, handle: string) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      crop: settings.crop ?? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
    };
    if (!settings.crop) setSettings((s) => ({ ...s, crop: dragRef.current!.crop }));
  };

  const onCropPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const c = { ...drag.crop };
    if (drag.handle === "move") {
      c.x = clamp(c.x + dx, 0, 1 - c.w);
      c.y = clamp(c.y + dy, 0, 1 - c.h);
    } else {
      // Corner handles: anchor the opposite corner, grow/shrink this one.
      if (drag.handle.includes("e")) c.w = clamp(c.w + dx, 0.05, 1 - c.x);
      if (drag.handle.includes("s")) c.h = clamp(c.h + dy, 0.05, 1 - c.y);
      if (drag.handle.includes("w")) {
        const nx = clamp(c.x + dx, 0, c.x + c.w - 0.05);
        c.w = c.w + (c.x - nx);
        c.x = nx;
      }
      if (drag.handle.includes("n")) {
        const ny = clamp(c.y + dy, 0, c.y + c.h - 0.05);
        c.h = c.h + (c.y - ny);
        c.y = ny;
      }
    }
    setSettings((s) => ({ ...s, crop: c }));
  };

  const endCropDrag = () => {
    dragRef.current = null;
  };

  const applyAspect = (ratio: number | null) => {
    if (!img) return;
    if (ratio === null) {
      setSettings((s) => ({ ...s, crop: null }));
      return;
    }
    const imgRatio = img.naturalWidth / img.naturalHeight;
    let w = 0.9;
    let h = 0.9;
    // Fit the requested ratio inside a 90% box.
    if (ratio >= imgRatio) {
      w = 0.9;
      h = (0.9 * imgRatio) / ratio;
    } else {
      h = 0.9;
      w = (0.9 * ratio) / imgRatio;
    }
    setSettings((s) => ({ ...s, crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } }));
    setMode("crop");
  };

  // ---- export ------------------------------------------------------------
  const exportSize = img
    ? (() => {
        const crop = settings.crop;
        const cw = crop ? crop.w * img.naturalWidth : img.naturalWidth;
        const ch = crop ? crop.h * img.naturalHeight : img.naturalHeight;
        const scale = Math.min(1, EXPORT_MAX / Math.max(cw, ch));
        return {
          w: Math.max(1, Math.round(cw * scale)),
          h: Math.max(1, Math.round(ch * scale)),
          nativeW: Math.round(cw),
          nativeH: Math.round(ch),
        };
      })()
    : null;

  const exportImage = useCallback(() => {
    if (!img || !source) return;
    setExporting(true);
    setExportNote(null);
    // Let the button state paint before the heavy canvas work.
    setTimeout(() => {
      try {
        const size = exportSize;
        if (!size) throw new Error("no image");
        const out = document.createElement("canvas");
        renderImage(out, img, settings, size.w, size.h, true, false);
        const mime =
          exportFormat === "png" ? "image/png" : exportFormat === "jpeg" ? "image/jpeg" : "image/webp";
        out.toBlob(
          (blob) => {
            setExporting(false);
            if (!blob) {
              setExportNote("Export failed. The browser could not write the file. Try PNG.");
              return;
            }
            const base = (source.title || "artwork").replace(/[^a-zA-Z0-9-_]+/g, "-").replace(/^-+|-+$/g, "") || "artwork";
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${base}-edited-${size.w}x${size.h}.${exportFormat === "jpeg" ? "jpg" : exportFormat}`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
            setExportNote(
              `Exported ${size.w} × ${size.h} px ${exportFormat.toUpperCase()}, the true resolution of this file, never upscaled. Your original is untouched.`,
            );
          },
          mime,
          0.92,
        );
      } catch {
        setExporting(false);
        setExportNote("Export failed. Try again, or reload the page and re-open the image.");
      }
    }, 30);
  }, [img, source, settings, exportFormat, exportSize]);

  // ---- saved edits ---------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    fetch("/api/saved-work?kind=photo-edit")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((json) => {
        if (!cancelled) setSaved((json.saved ?? []) as SavedEdit[]);
      })
      .catch(() => {
        if (!cancelled) setNotice("Saved edits could not be loaded. Saving may still work.");
      })
      .finally(() => {
        if (!cancelled) setSavedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveEdit = useCallback(async () => {
    if (!img || !source) return;
    const title = saveName.trim() || `${source.title}: edit`;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/saved-work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "photo-edit",
          title,
          data: { settings, sourceTitle: source.title },
          artworkId: source.kind === "artwork" ? source.artworkId : undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "save failed");
      setSaved((list) => [json.saved as SavedEdit, ...list]);
      setSaveName("");
      setNotice(`Saved as “${title}”.`);
    } catch {
      setNotice("Could not save this edit. Check you are still signed in and try again.");
    } finally {
      setSaving(false);
    }
  }, [img, source, saveName, settings]);

  const applySaved = useCallback(
    async (entry: SavedEdit) => {
      const parsed = parseSavedSettings(entry.data);
      if (!parsed) {
        setNotice("That saved edit could not be read.");
        return;
      }
      setSettings(parsed);
      setMode("edit");
      if (entry.artworkId) {
        const art = allArtworks.find((a) => a.id === entry.artworkId);
        if (art) {
          loadSource({ kind: "artwork", artworkId: art.id, title: art.title, url: art.imageUrl });
          setNotice(`Applied “${entry.title}” to ${art.title}.`);
          return;
        }
        // The saved edit may point at a library-only work that is not
        // in this page's list yet: look it up in the library.
        try {
          const work = (await fetchLibraryWorks()).find((item) => item.id === entry.artworkId);
          if (work?.imageUrl) {
            setLibraryArtworks((current) => [
              { id: work.id, title: work.title, medium: work.medium, year: work.year, imageUrl: work.imageUrl as string },
              ...current.filter((a) => a.id !== work.id),
            ]);
            loadSource({ kind: "artwork", artworkId: work.id, title: work.title, url: work.imageUrl });
            setNotice(`Applied “${entry.title}” to ${work.title}.`);
            return;
          }
        } catch {
          // Library unreachable: fall through to the plain notice.
        }
      }
      setNotice(`Applied “${entry.title}”. Open the matching photo to see it on the image.`);
    },
    [allArtworks, loadSource],
  );

  const renameSaved = useCallback(async (id: string, title: string) => {
    const clean = title.trim();
    if (!clean) return;
    try {
      const res = await fetch("/api/saved-work", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, title: clean }),
      });
      if (!res.ok) throw new Error("rename failed");
      setSaved((list) => list.map((e) => (e.id === id ? { ...e, title: clean } : e)));
      setRenamingId(null);
    } catch {
      setNotice("Could not rename that edit.");
    }
  }, []);

  const deleteSaved = useCallback(async (id: string, title: string) => {
    try {
      const res = await fetch(`/api/saved-work?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete failed");
      setConfirmDeleteId(null);
      setSaved((list) => list.filter((e) => e.id !== id));
    } catch {
      setNotice("Could not delete that edit.");
    }
  }, []);

  const set = <K extends keyof EditSettings>(key: K, value: EditSettings[K]) =>
    setSettings((s) => ({ ...s, [key]: value }));

  const crop = settings.crop ?? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };

  const applyPreset = (values: Partial<EditSettings>) =>
    setSettings((current) => ({ ...current, ...values }));
  const presetActive = (values: Partial<EditSettings>) =>
    Object.entries(values).every(([key, value]) => settings[key as keyof EditSettings] === value);

  const moveSplit = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0) setSplit(clamp(((clientX - rect.left) / rect.width) * 100, 2, 98));
  };

  return (
    <div className="plab">
      <style>{`
        /* Photography Lab v2 (maquette 03): the photo is the hero, with a
           sliding before/after handle; preset chips and the four
           essential sliders beside it, everything else folded. Warm
           gallery white, Lakisa night blue #203E64, Lakisa gold, no
           green. The local tokens also restyle the LibraryPicker. */
        .plab {
          --navy: #203e64; --gold: #b08d4f; --gold-soft: #d2af69;
          --paper: #faf7f1; --card: #ffffff; --line: #e8e0d2;
          --ink: #22344a; --muted: #6f7680;
          --surface-2: #f3eee3; --surface-3: #ffffff;
          display: grid; gap: 16px; color: var(--ink);
        }
        .plab-hero { background: var(--paper); border: 1px solid var(--line); border-radius: 28px; padding: 24px; box-shadow: 0 24px 60px rgba(32,62,100,.08); }
        .plab-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(300px, .85fr); gap: 32px; align-items: start; }
        @media (max-width: 900px) { .plab-grid { grid-template-columns: 1fr; } .plab-hero { padding: 16px; border-radius: 22px; } }
        /* Desktop: fill the viewport like the other tools; the photo
           column never scrolls, only the controls do (hidden scrollbar). */
        @media (min-width: 901px) {
          .plab { height: calc(100dvh - 280px); min-height: 580px; grid-template-rows: auto minmax(0, 1fr); }
          .plab-hero { min-height: 0; }
          .plab-grid { height: 100%; min-height: 0; align-items: stretch; }
          .plab-preview-col { min-height: 0; display: flex; flex-direction: column; }
          .plab-stage { flex: 1 1 auto; min-height: 0; }
          /* Cap the canvas height so a portrait photo fits the stage
             whole (handle and bottom edge visible); the inner wrapper
             shrink-wraps it, keeping before/after aligned. */
          .plab-stage canvas.plab-main { max-width: 100%; max-height: calc(100dvh - 470px); width: auto; height: auto; }
          .plab-controls { min-height: 0; overflow-y: auto; scrollbar-width: none; padding-right: 2px; }
          .plab-controls::-webkit-scrollbar { display: none; }
        }
        .plab-source { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
        .plab-source .plab-select { flex: 1 1 240px; }
        .plab-source-note { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.55; }
        .plab-source-note strong { color: var(--navy); }
        .plab-stage { position: relative; border-radius: 20px; background: linear-gradient(160deg, #f3eee3, #ece3d0); min-height: 340px; display: grid; place-items: center; overflow: hidden; padding: 14px; }
        .plab-stage canvas.plab-main { max-width: 100%; height: auto; display: block; background: #fdfdfc; border-radius: 12px; box-shadow: 0 14px 34px rgba(32,62,100,.16); }
        .plab-stage-inner { position: relative; line-height: 0; }
        .plab-before { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 12px; pointer-events: none; }
        .plab-tag { position: absolute; top: 12px; z-index: 3; background: rgba(255,255,255,.92); color: var(--navy); font-size: 12px; font-weight: 700; line-height: 1; padding: 7px 13px; border-radius: 999px; box-shadow: 0 6px 16px rgba(32,62,100,.16); pointer-events: none; }
        .plab-tag-before { left: 12px; }
        .plab-tag-after { right: 12px; }
        .plab-split { position: absolute; top: 0; bottom: 0; z-index: 4; width: 34px; margin-left: -17px; cursor: ew-resize; touch-action: none; background: transparent; border: 0; padding: 0; }
        .plab-split::before { content: ""; position: absolute; top: 0; bottom: 0; left: 50%; width: 2px; margin-left: -1px; background: #ffffff; box-shadow: 0 0 0 1px rgba(32,62,100,.18); }
        .plab-split-knob { position: absolute; left: 50%; top: 62%; transform: translate(-50%, -50%); width: 34px; height: 34px; border-radius: 50%; background: #ffffff; border: 1.5px solid var(--gold-soft); color: var(--navy); display: grid; place-items: center; font-size: 13px; font-weight: 800; letter-spacing: 1px; box-shadow: 0 8px 20px rgba(32,62,100,.22); }
        .plab-split:focus-visible { outline: 2px solid var(--gold); outline-offset: -2px; }
        .plab-empty { padding: 44px 24px; text-align: center; color: var(--muted); line-height: 1.65; max-width: 460px; font-size: 13.5px; }
        .plab-empty strong { display: block; font-family: "Fraunces", Georgia, serif; font-weight: 500; color: var(--navy); font-size: 26px; line-height: 1.15; margin-bottom: 10px; }
        .plab-cropbox { position: absolute; border: 2px solid #ffffff; background: rgba(255,255,255,.06); box-shadow: 0 0 0 9999px rgba(32,62,100,.35); cursor: move; touch-action: none; z-index: 3; }
        .plab-handle { position: absolute; width: 18px; height: 18px; background: var(--navy); border: 2px solid #ffffff; border-radius: 50%; touch-action: none; }
        .plab-handle-nw { left: -9px; top: -9px; cursor: nwse-resize; }
        .plab-handle-ne { right: -9px; top: -9px; cursor: nesw-resize; }
        .plab-handle-sw { left: -9px; bottom: -9px; cursor: nesw-resize; }
        .plab-handle-se { right: -9px; bottom: -9px; cursor: nwse-resize; }
        .plab-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
        .plab-bar .plab-meta { margin-left: auto; color: var(--muted); font-size: 12px; }
        .plab-seg { display: inline-flex; background: var(--surface-2); border: 1px solid var(--line); border-radius: 999px; padding: 3px; }
        .plab-seg button { border: 0; background: transparent; padding: 6px 13px; font-size: 12px; font-weight: 700; color: var(--muted); cursor: pointer; border-radius: 999px; }
        .plab-seg button[aria-pressed="true"] { background: #ffffff; color: var(--navy); box-shadow: 0 2px 8px rgba(32,62,100,.12); }
        .plab-btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 999px; background: #ffffff; color: var(--navy); padding: 8px 15px; font-size: 12.5px; font-weight: 700; cursor: pointer; }
        .plab-btn:hover:not(:disabled) { border-color: var(--gold-soft); }
        .plab-btn:disabled { opacity: .45; cursor: default; }
        .plab-btn-navy { background: var(--navy); border-color: var(--navy); color: #ffffff; }
        .plab-btn-navy:hover:not(:disabled) { background: #2a4e7c; border-color: #2a4e7c; }
        .plab-btn[aria-pressed="true"] { background: var(--navy); border-color: var(--navy); color: #ffffff; }
        .plab-controls { display: grid; gap: 18px; align-content: start; }
        .plab-kicker { margin: 0 0 10px; color: var(--gold); font-size: 11px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
        .plab-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .plab-chip { border: 1px solid var(--line); background: #ffffff; color: var(--muted); border-radius: 999px; padding: 8px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
        .plab-chip:hover:not(:disabled) { border-color: var(--gold-soft); color: var(--navy); }
        .plab-chip[aria-pressed="true"] { background: var(--navy); border-color: var(--navy); color: #ffffff; }
        .plab-chip:disabled { opacity: .45; cursor: default; }
        .plab-slider { display: grid; grid-template-columns: 104px 1fr 46px; gap: 12px; align-items: center; padding: 9px 0; font-size: 13.5px; }
        .plab-slider label { color: var(--muted); font-weight: 600; }
        .plab-slider output { text-align: right; color: var(--navy); font-weight: 700; font-variant-numeric: tabular-nums; }
        .plab-slider input[type="range"] { -webkit-appearance: none; appearance: none; width: 100%; height: 4px; border-radius: 99px; background: var(--line); outline: none; cursor: pointer; }
        .plab-slider input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 19px; height: 19px; border-radius: 50%; background: #ffffff; border: 1.5px solid var(--gold-soft); box-shadow: inset 0 0 0 4px #ffffff, inset 0 0 0 9px var(--gold-soft), 0 2px 6px rgba(32,62,100,.18); }
        .plab-slider input[type="range"]::-moz-range-thumb { width: 17px; height: 17px; border-radius: 50%; background: #ffffff; border: 1.5px solid var(--gold-soft); box-shadow: inset 0 0 0 4px #ffffff, inset 0 0 0 9px var(--gold-soft); }
        .plab-slider input[type="range"]:disabled { opacity: .45; cursor: default; }
        .plab-export-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; border-top: 1px solid var(--line); padding-top: 16px; }
        .plab-export-row .plab-format-label { color: var(--muted); font-size: 13.5px; font-weight: 600; margin-right: auto; }
        .plab-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
        .plab-select, .plab-input { height: 38px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; background: #ffffff; color: var(--ink); font-size: 13px; outline: none; min-width: 0; }
        .plab-select:focus, .plab-input:focus { border-color: var(--gold-soft); }
        .plab-input { flex: 1; border-radius: 12px; }
        .plab-note { margin: 10px 0 0; color: var(--muted); font-size: 12.5px; line-height: 1.6; }
        .plab-note strong { color: var(--navy); }
        .plab-compare { user-select: none; -webkit-user-select: none; }
        .plab-fold { border-top: 1px solid var(--line); padding-top: 6px; }
        .plab-fold > summary { list-style: none; cursor: pointer; display: flex; justify-content: space-between; align-items: center; padding: 10px 0; font-family: "Fraunces", Georgia, serif; font-size: 18px; color: var(--navy); }
        .plab-fold > summary::-webkit-details-marker { display: none; }
        .plab-fold > summary::after { content: "+"; color: var(--gold); font-family: "DM Sans", sans-serif; font-size: 18px; }
        .plab-fold[open] > summary::after { content: "–"; }
        .plab-fold-body { padding: 2px 0 12px; }
        .plab-fold-body > p { margin: 0 0 12px; color: var(--muted); font-size: 12.5px; line-height: 1.6; }
        .plab-fold fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
        .plab-saved { display: grid; gap: 8px; }
        .plab-saved-item { display: flex; gap: 8px; align-items: center; border: 1px solid var(--line); border-radius: 12px; background: #ffffff; padding: 8px 12px; font-size: 12.5px; }
        .plab-saved-item strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--navy); }
        .plab-saved-item small { color: var(--muted); }
        .plab-link { border: 0; background: transparent; color: var(--muted); font-size: 12px; cursor: pointer; padding: 4px 2px; text-decoration: underline; text-underline-offset: 2px; }
        .plab-link:hover { color: var(--navy); }
      `}</style>

      {/* ---- Source picker ---- */}
      <div>
        <div className="plab-source">
          <select
            className="plab-select"
            aria-label="Artwork with a photo"
            value={source?.kind === "artwork" ? source.artworkId : ""}
            onChange={(e) => {
              if (e.target.value) pickArtwork(e.target.value);
            }}
          >
            <option value="">{allArtworks.length ? "Your artworks with photos…" : "No artworks with photos yet"}</option>
            {allArtworks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
                {a.year ? ` (${a.year})` : ""}
                {a.medium ? `, ${a.medium}` : ""}
              </option>
            ))}
          </select>
          <LibraryPicker media="image" allowUpload onPick={pickLibraryWork} />
          <button type="button" className="plab-btn" onClick={() => fileRef.current?.click()}>
            Upload a photo
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              onUploadFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
        {registerNote && <p className="plab-note" role="status">{registerNote}</p>}
        {source && (
          <p className="plab-note">
            <strong>Editing:</strong> {source.title}
            {img ? ` · ${img.naturalWidth} × ${img.naturalHeight} px` : ""}
            {source.kind === "artwork" ? " · from your inventory" : " · uploaded from this device"}
            {" · an upload is added to your library, ready in every other tool."}
          </p>
        )}
      </div>

      <div className="plab-hero">
        <div className="plab-grid">
          {/* ---- Photo hero: before / after ---- */}
          <div className="plab-preview-col">
            <div className="plab-stage" ref={stageRef}>
              {!img && !loadingImage && (
                <div className="plab-empty">
                  <strong>No photo open yet.</strong>
                  Choose one of your artworks above, or upload a photo of a work on paper. For the best
                  result, photograph the work straight on, in even daylight, with the whole sheet
                  (including its white border) in the frame. The lab will help you straighten it, crop
                  to the edge, and clean the background.
                </div>
              )}
              {loadingImage && <div className="plab-empty">Opening your photo…</div>}
              {imgError && !img && (
                <div className="plab-empty">
                  <strong>Could not open that photo.</strong>
                  {imgError}
                </div>
              )}
              {img && (
                <div className="plab-stage-inner">
                  <canvas ref={canvasRef} className="plab-main" aria-label="Photo preview" />
                  {mode === "edit" && !showOriginal && (
                    <>
                      <canvas
                        ref={originalCanvasRef}
                        className="plab-before"
                        style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                        aria-hidden="true"
                      />
                      <span className="plab-tag plab-tag-before">Before</span>
                      <span className="plab-tag plab-tag-after">After</span>
                      <button
                        type="button"
                        className="plab-split"
                        style={{ left: `${split}%` }}
                        role="slider"
                        aria-label="Before and after comparison"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(split)}
                        onPointerDown={(e) => {
                          splitDragRef.current = true;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          const inner = e.currentTarget.parentElement;
                          if (inner) moveSplit(e.clientX, inner);
                        }}
                        onPointerMove={(e) => {
                          if (!splitDragRef.current) return;
                          const inner = e.currentTarget.parentElement;
                          if (inner) moveSplit(e.clientX, inner);
                        }}
                        onPointerUp={() => {
                          splitDragRef.current = false;
                        }}
                        onPointerCancel={() => {
                          splitDragRef.current = false;
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowLeft") setSplit((v) => clamp(v - 4, 2, 98));
                          if (e.key === "ArrowRight") setSplit((v) => clamp(v + 4, 2, 98));
                        }}
                      >
                        <span className="plab-split-knob" aria-hidden="true">‹›</span>
                      </button>
                    </>
                  )}
                  {mode === "crop" && (
                    <div
                      className="plab-cropbox"
                      style={{
                        left: `${crop.x * 100}%`,
                        top: `${crop.y * 100}%`,
                        width: `${crop.w * 100}%`,
                        height: `${crop.h * 100}%`,
                      }}
                      onPointerDown={(e) => onCropPointerDown(e, "move")}
                      onPointerMove={onCropPointerMove}
                      onPointerUp={endCropDrag}
                      onPointerCancel={endCropDrag}
                      role="group"
                      aria-label="Crop rectangle: drag to move, drag a corner to resize"
                    >
                      {(["nw", "ne", "sw", "se"] as const).map((h) => (
                        <span
                          key={h}
                          className={`plab-handle plab-handle-${h}`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            onCropPointerDown(e, h);
                          }}
                          onPointerMove={onCropPointerMove}
                          onPointerUp={endCropDrag}
                          onPointerCancel={endCropDrag}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {img && (
              <div className="plab-bar">
                <div className="plab-seg" role="group" aria-label="Preview mode">
                  <button type="button" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>
                    Edit view
                  </button>
                  <button type="button" aria-pressed={mode === "crop"} onClick={() => setMode("crop")}>
                    Crop view
                  </button>
                </div>
                <button
                  type="button"
                  className="plab-btn plab-compare"
                  onPointerDown={() => setShowOriginal(true)}
                  onPointerUp={() => setShowOriginal(false)}
                  onPointerLeave={() => setShowOriginal(false)}
                  onPointerCancel={() => setShowOriginal(false)}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  Hold to see original
                </button>
                <span className="plab-meta">
                  {showOriginal
                    ? "Showing the original photo"
                    : mode === "crop"
                      ? "Drag the rectangle to set the crop"
                      : exportSize
                        ? `Export will be ${exportSize.w} × ${exportSize.h} px`
                        : ""}
                </span>
              </div>
            )}
            {imgError && img && <p className="plab-note">{imgError}</p>}
          </div>

          {/* ---- Controls ---- */}
          <div className="plab-controls">
            <div>
              <p className="plab-kicker">Presets</p>
              <div className="plab-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="plab-chip"
                    disabled={!img}
                    aria-pressed={presetActive(preset.values)}
                    onClick={() => applyPreset(preset.values)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <fieldset disabled={!img} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <Slider label="Light" value={settings.brightness} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("brightness", v)} />
              <Slider label="Contrast" value={settings.contrast} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("contrast", v)} />
              <Slider label="Sharpness" value={settings.sharpen} min={0} max={100} step={1} unit="" signed onChange={(v) => set("sharpen", v)} />
              <Slider label="Warmth" value={settings.temperature} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("temperature", v)} />
            </fieldset>

            <div>
              <div className="plab-export-row">
                <span className="plab-format-label">Format</span>
                <div className="plab-seg" role="group" aria-label="Export format">
                  {(["jpeg", "png", "webp"] as const).map((format) => (
                    <button
                      key={format}
                      type="button"
                      aria-pressed={exportFormat === format}
                      onClick={() => setExportFormat(format)}
                    >
                      {format.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              <div className="plab-row" style={{ marginTop: 14, justifyContent: "space-between" }}>
                <button type="button" className="plab-btn" disabled={!img || isDefault(settings)} onClick={() => setSettings(DEFAULT_SETTINGS)}>
                  Reset
                </button>
                <button type="button" className="plab-btn plab-btn-navy" disabled={!img || exporting} onClick={exportImage}>
                  {exporting ? "Exporting…" : "Export the photo"}
                </button>
              </div>
              {exportSize && img && (
                <p className="plab-note">
                  Export size: <strong>{exportSize.w} × {exportSize.h} px</strong>
                  {exportSize.nativeW !== exportSize.w || exportSize.nativeH !== exportSize.h
                    ? ` (scaled down from ${exportSize.nativeW} × ${exportSize.nativeH} px to fit the 4096 px cap, never upscaled)`
                    : " (full original resolution, never upscaled)"}
                  .
                </p>
              )}
              {exportNote && <p className="plab-note">{exportNote}</p>}
              <p className="plab-note">Your original is never touched. Edits live as settings until you export.</p>
            </div>

            <details className="plab-fold">
              <summary>More light &amp; colour</summary>
              <div className="plab-fold-body">
                <p>Applied live to the preview. Nothing is written to your original photo.</p>
                <fieldset disabled={!img}>
                  <Slider label="Exposure" value={settings.exposure} min={-2} max={2} step={0.05} unit="" onChange={(v) => set("exposure", v)} />
                  <Slider label="Highlights" value={settings.highlights} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("highlights", v)} />
                  <Slider label="Shadows" value={settings.shadows} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("shadows", v)} />
                  <Slider label="Saturation" value={settings.saturation} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("saturation", v)} />
                  <Slider label="Tint" value={settings.tint} min={-100} max={100} step={1} unit="" signed onChange={(v) => set("tint", v)} />
                </fieldset>
              </div>
            </details>

            <details className="plab-fold">
              <summary>Crop &amp; straighten</summary>
              <div className="plab-fold-body">
                <p>
                  Fix the framing first. Edge detection scans in from the borders for the first non-white
                  row and column. It is an estimate, so check the rectangle in Crop view before you export.
                </p>
                <fieldset disabled={!img}>
                  <div className="plab-row" style={{ marginBottom: 12 }}>
                    {ASPECTS.map((a) => (
                      <button
                        key={a.label}
                        type="button"
                        className="plab-btn"
                        onClick={() => applyAspect(a.ratio)}
                        aria-pressed={
                          a.ratio === null
                            ? settings.crop === null
                            : !!settings.crop &&
                              Math.abs(settings.crop.w / settings.crop.h - a.ratio) < 0.02
                        }
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                  <div className="plab-row">
                    <button type="button" className="plab-btn" onClick={detectEdges} disabled={detecting}>
                      {detecting ? "Detecting…" : "Detect artwork edges"}
                    </button>
                    <button
                      type="button"
                      className="plab-btn"
                      onClick={() => {
                        setSettings((s) => ({ ...s, crop: null }));
                        setMode("edit");
                      }}
                    >
                      Clear crop
                    </button>
                  </div>
                  {detectNote && <p className="plab-note">{detectNote}</p>}
                  <Slider label="Rotate" value={settings.rotate} min={-45} max={45} step={0.1} unit="°" onChange={(v) => set("rotate", v)} />
                  <Slider label="Skew horizontal" value={settings.skewX} min={-30} max={30} step={0.1} unit="°" onChange={(v) => set("skewX", v)} />
                  <Slider label="Skew vertical" value={settings.skewY} min={-30} max={30} step={0.1} unit="°" onChange={(v) => set("skewY", v)} />
                </fieldset>
              </div>
            </details>

            <details className="plab-fold">
              <summary>Clean background</summary>
              <div className="plab-fold-body">
                <p>
                  For photos of works on white paper. Pixels brighter than the threshold drift toward pure
                  white. It only ever touches near-white areas, never the artwork itself. Keep the
                  strength low if the paper has warm tones you want to keep.
                </p>
                <fieldset disabled={!img}>
                  <Slider label="Strength" value={settings.cleanBg} min={0} max={100} step={1} unit="%" onChange={(v) => set("cleanBg", v)} />
                  <Slider label="Threshold" value={settings.cleanThreshold} min={200} max={255} step={1} unit="" onChange={(v) => set("cleanThreshold", v)} />
                </fieldset>
              </div>
            </details>

            <details className="plab-fold">
              <summary>Saved edits</summary>
              <div className="plab-fold-body">
                <p>
                  Saved edits keep your settings for an artwork, so you can re-apply them later. To change
                  one, apply it, adjust the settings, save it again under the same name, then delete the
                  older copy.
                </p>
                <div className="plab-row">
                  <input
                    className="plab-input"
                    type="text"
                    placeholder="Name this edit: e.g. “Nose Ring, catalogue crop”"
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    disabled={!img}
                    maxLength={200}
                  />
                  <button type="button" className="plab-btn" disabled={!img || saving} onClick={saveEdit}>
                    {saving ? "Saving…" : "Save edit"}
                  </button>
                </div>
                {notice && <p className="plab-note">{notice}</p>}
                <div className="plab-saved" style={{ marginTop: 14 }}>
                  {savedLoading && <p className="plab-note">Loading your saved edits…</p>}
                  {!savedLoading && saved.length === 0 && (
                    <p className="plab-note">No saved edits yet.</p>
                  )}
                  {saved.map((entry) => (
                    <div key={entry.id} className="plab-saved-item">
                      {renamingId === entry.id ? (
                        <input
                          className="plab-input"
                          value={renameValue}
                          autoFocus
                          maxLength={200}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void renameSaved(entry.id, renameValue);
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                        />
                      ) : (
                        <strong>{entry.title}</strong>
                      )}
                      <small>{new Date(entry.updatedAt).toLocaleDateString()}</small>
                      {renamingId === entry.id ? (
                        <>
                          <button type="button" className="plab-link" onClick={() => void renameSaved(entry.id, renameValue)}>
                            Save
                          </button>
                          <button type="button" className="plab-link" onClick={() => setRenamingId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="plab-link" onClick={() => void applySaved(entry)}>
                            Apply
                          </button>
                          <button
                            type="button"
                            className="plab-link"
                            onClick={() => {
                              setRenamingId(entry.id);
                              setRenameValue(entry.title);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="plab-link"
                            onClick={() => {
                              if (confirmDeleteId === entry.id) {
                                setConfirmDeleteId(null);
                                void deleteSaved(entry.id, entry.title);
                              } else {
                                setConfirmDeleteId(entry.id);
                                window.setTimeout(
                                  () => setConfirmDeleteId((current) => (current === entry.id ? null : current)),
                                  10000,
                                );
                              }
                            }}
                          >
                            {confirmDeleteId === entry.id ? "Click again to delete" : "Delete"}
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  signed = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  signed?: boolean;
  onChange: (v: number) => void;
}) {
  const shown = Number.isInteger(step) ? String(Math.round(value)) : value.toFixed(1);
  const display = signed && value > 0 ? `+${shown}` : shown;
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="plab-slider">
      <label>{label}</label>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{
          background: `linear-gradient(to right, var(--gold-soft) 0%, var(--gold-soft) ${pct}%, var(--line) ${pct}%, var(--line) 100%)`,
        }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output>
        {display}
        {unit}
      </output>
    </div>
  );
}
