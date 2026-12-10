// Atelier fonts — the 8 fonts the editor shipped with, plus 100 Google
// Fonts (free, no key) organised by type: 108 fonts in total.
// The editor loads Google Fonts on demand (one stylesheet per family,
// only when a font is previewed or applied); the export downloads the
// matching TTF from Google Fonts at export time (cached in /tmp) and
// falls back to a close bundled font when a download fails.
// `weights` lists the static weights the family ships; `italic` says
// whether an italic face exists. All 100 Google families were checked
// against the Google Fonts css2 API (Dec 2026) with exactly these axes.

export type AtelierFontType = "serif" | "sans" | "handwriting" | "monospace" | "display";

export type AtelierFont = {
  /** Display name — also the Fabric fontFamily value stored in designs. */
  name: string;
  type: AtelierFontType;
  /** False for the system fonts that ship with the editor (no download). */
  google: boolean;
  weights: number[];
  italic: boolean;
};

export const ATELIER_FONT_TYPES: { id: AtelierFontType | "all"; label: string }[] = [
  { id: "all", label: "Toutes" },
  { id: "serif", label: "Serif" },
  { id: "sans", label: "Sans-serif" },
  { id: "handwriting", label: "Manuscrit" },
  { id: "monospace", label: "Monospace" },
  { id: "display", label: "Décoratif" },
];

// The 8 fonts the editor shipped with.
const BUILT_IN_FONTS: AtelierFont[] = [
  { name: "Manrope", type: "sans", google: true, weights: [400, 700], italic: false },
  { name: "DM Sans", type: "sans", google: true, weights: [400, 700], italic: true },
  { name: "Georgia", type: "serif", google: false, weights: [400, 700], italic: true },
  { name: "Arial", type: "sans", google: false, weights: [400, 700], italic: true },
  { name: "Times New Roman", type: "serif", google: false, weights: [400, 700], italic: true },
  { name: "Courier New", type: "monospace", google: false, weights: [400, 700], italic: true },
  { name: "Trebuchet MS", type: "sans", google: false, weights: [400, 700], italic: true },
  { name: "Verdana", type: "sans", google: false, weights: [400, 700], italic: true },
];

// [nom, type, graisses, italique] — 100 Google Fonts.
const GOOGLE_FONTS: [string, AtelierFontType, number[], boolean][] = [
  // Serif (20)
  ["Playfair Display", "serif", [400, 700], true],
  ["Fraunces", "serif", [400, 700], true],
  ["Cormorant Garamond", "serif", [400, 700], true],
  ["Lora", "serif", [400, 700], true],
  ["Merriweather", "serif", [400, 700], true],
  ["Libre Baskerville", "serif", [400, 700], true],
  ["EB Garamond", "serif", [400, 700], true],
  ["Crimson Pro", "serif", [400, 700], true],
  ["Spectral", "serif", [400, 700], true],
  ["Source Serif 4", "serif", [400, 700], true],
  ["Noto Serif", "serif", [400, 700], true],
  ["PT Serif", "serif", [400, 700], true],
  ["Bitter", "serif", [400, 700], true],
  ["Zilla Slab", "serif", [400, 700], true],
  ["Roboto Slab", "serif", [400, 700], false],
  ["Arvo", "serif", [400, 700], true],
  ["Josefin Slab", "serif", [400, 700], true],
  ["Gloock", "serif", [400], false],
  ["Italiana", "serif", [400], false],
  ["Cormorant", "serif", [400, 700], true],
  // Sans-serif (30)
  ["Inter", "sans", [400, 700], true],
  ["Roboto", "sans", [400, 700], true],
  ["Open Sans", "sans", [400, 700], true],
  ["Montserrat", "sans", [400, 700], true],
  ["Poppins", "sans", [400, 700], true],
  ["Raleway", "sans", [400, 700], true],
  ["Nunito", "sans", [400, 700], true],
  ["Lato", "sans", [400, 700], true],
  ["Oswald", "sans", [400, 700], false],
  ["Work Sans", "sans", [400, 700], true],
  ["Source Sans 3", "sans", [400, 700], true],
  ["Fira Sans", "sans", [400, 700], true],
  ["PT Sans", "sans", [400, 700], true],
  ["Rubik", "sans", [400, 700], true],
  ["Barlow", "sans", [400, 700], true],
  ["Archivo", "sans", [400, 700], true],
  ["Jost", "sans", [400, 700], true],
  ["Quicksand", "sans", [400, 700], false],
  ["Comfortaa", "sans", [400, 700], false],
  ["Varela Round", "sans", [400], false],
  ["Karla", "sans", [400, 700], true],
  ["Heebo", "sans", [400, 700], false],
  ["Cabin", "sans", [400, 700], true],
  ["Dosis", "sans", [400, 700], false],
  ["Exo 2", "sans", [400, 700], true],
  ["Titillium Web", "sans", [400, 700], true],
  ["Ubuntu", "sans", [400, 700], true],
  ["Noto Sans", "sans", [400, 700], true],
  ["Public Sans", "sans", [400, 700], true],
  ["Mulish", "sans", [400, 700], true],
  // Manuscrit (20)
  ["Dancing Script", "handwriting", [400, 700], false],
  ["Pacifico", "handwriting", [400], false],
  ["Caveat", "handwriting", [400, 700], false],
  ["Satisfy", "handwriting", [400], false],
  ["Great Vibes", "handwriting", [400], false],
  ["Allura", "handwriting", [400], false],
  ["Sacramento", "handwriting", [400], false],
  ["Shadows Into Light", "handwriting", [400], false],
  ["Kalam", "handwriting", [400, 700], false],
  ["Indie Flower", "handwriting", [400], false],
  ["Permanent Marker", "handwriting", [400], false],
  ["Homemade Apple", "handwriting", [400], false],
  ["La Belle Aurore", "handwriting", [400], false],
  ["Yellowtail", "handwriting", [400], false],
  ["Lobster", "handwriting", [400], false],
  ["Amatic SC", "handwriting", [400, 700], false],
  ["Cookie", "handwriting", [400], false],
  ["Alex Brush", "handwriting", [400], false],
  ["Parisienne", "handwriting", [400], false],
  ["Pinyon Script", "handwriting", [400], false],
  // Monospace (10)
  ["JetBrains Mono", "monospace", [400, 700], true],
  ["Roboto Mono", "monospace", [400, 700], true],
  ["Source Code Pro", "monospace", [400, 700], true],
  ["Fira Code", "monospace", [400, 700], false],
  ["Space Mono", "monospace", [400, 700], true],
  ["IBM Plex Mono", "monospace", [400, 700], true],
  ["Ubuntu Mono", "monospace", [400, 700], true],
  ["Inconsolata", "monospace", [400, 700], false],
  ["PT Mono", "monospace", [400], true],
  ["Cutive Mono", "monospace", [400], false],
  // Décoratif (20)
  ["Bebas Neue", "display", [400], false],
  ["Anton", "display", [400], false],
  ["Abril Fatface", "display", [400], false],
  ["Cinzel", "display", [400, 700], false],
  ["Righteous", "display", [400], false],
  ["Fredoka", "display", [400, 700], false],
  ["Bangers", "display", [400], false],
  ["Alfa Slab One", "display", [400], false],
  ["Archivo Black", "display", [400], false],
  ["Bungee", "display", [400], false],
  ["Monoton", "display", [400], false],
  ["Orbitron", "display", [400, 700], false],
  ["Audiowide", "display", [400], false],
  ["Black Ops One", "display", [400], false],
  ["Changa", "display", [400, 700], false],
  ["Lilita One", "display", [400], false],
  ["Titan One", "display", [400], false],
  ["Shrikhand", "display", [400], false],
  ["Fascinate Inline", "display", [400], false],
  ["Zen Dots", "display", [400], false],
];

export const ATELIER_FONTS: AtelierFont[] = [
  ...BUILT_IN_FONTS,
  ...GOOGLE_FONTS.map(([name, type, weights, italic]) => ({ name, type, google: true, weights, italic })),
];

export function atelierFontByName(name: string): AtelierFont | null {
  const found = ATELIER_FONTS.find((font) => font.name.toLowerCase() === name.trim().toLowerCase());
  return found ?? null;
}
