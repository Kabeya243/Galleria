// Atelier home (Canva-like): the first screen of the portfolio builder.
// Shows the user's saved designs and the templates, then the editor opens
// from a card (or from "Creer un design" for a blank page). Designs and
// templates are fetched client-side from the Atelier APIs — nothing is
// hard-coded, so the list always matches what the editor itself sees.
//
// "Creer un design" opens a dialog (Photoshop / Canva style) with size
// presets, a custom size (px, mm, cm at 96 dpi), orientation and a
// background color. The choice travels to the editor through the URL
// (?new=1&w=…&h=…&bg=…&name=…); without parameters the editor still
// opens the historic blank 1080x1080 white page.

"use client";

import { useEffect, useMemo, useState } from "react";
import "./atelier-home.css";

type AtelierDesign = {
  id: string;
  name: string;
  updatedAt?: string;
  thumbnail?: string | null;
  width?: number | null;
  height?: number | null;
};

type AtelierTemplateObject = {
  type?: string;
  text?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  rx?: number;
  ry?: number;
  fontSize?: number;
  fill?: string | null;
  fontFamily?: string;
  fontWeight?: string | number;
  stroke?: string | null;
  strokeWidth?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  points?: { x: number; y: number }[];
};

type AtelierTemplate = {
  id: string;
  name: string;
  category?: string;
  pages?: { width: number; height: number; background?: string; objects?: AtelierTemplateObject[] }[];
};

// Conversion d'unites a 96 ppp (meme regle que « Creer votre format »
// dans l'editeur) : 1 pouce = 96 px, 1 mm = 96 / 25,4 px,
// 1 cm = 96 / 2,54 px. A4 (210 x 297 mm) donne donc 794 x 1123 px,
// comme les modeles existants. La validation de l'editeur accepte
// des pages de 1 a 6000 px : la boite applique la meme limite.
const PX_PER_MM = 96 / 25.4;
const PX_PER_CM = 96 / 2.54;
const MAX_CREATE_PX = 6000;

type CreateUnit = "px" | "mm" | "cm";
type CreatePreset = { id: string; name: string; w: number; h: number };
type CreateCategory = { id: string; label: string; presets: CreatePreset[] };

const CREATE_CATEGORIES: CreateCategory[] = [
  {
    id: "social",
    label: "Réseaux sociaux",
    presets: [
      { id: "ig-post", name: "Publication Instagram", w: 1080, h: 1080 },
      { id: "ig-story", name: "Story Instagram", w: 1080, h: 1920 },
      { id: "ig-portrait", name: "Portrait Instagram", w: 1080, h: 1350 },
      { id: "fb-post", name: "Publication Facebook", w: 1200, h: 630 },
      { id: "banner", name: "Bannière", w: 1200, h: 628 },
      { id: "pinterest", name: "Épingle Pinterest", w: 1000, h: 1500 },
    ],
  },
  {
    id: "docs",
    label: "Documents",
    presets: [
      { id: "a4", name: "A4", w: 794, h: 1123 },
      { id: "a5", name: "A5", w: 559, h: 794 },
      { id: "letter", name: "Lettre", w: 816, h: 1056 },
    ],
  },
  {
    id: "slides",
    label: "Présentations",
    presets: [
      { id: "slides-16-9", name: "Présentation 16:9", w: 1920, h: 1080 },
      { id: "slides-4-3", name: "Présentation 4:3", w: 1024, h: 768 },
    ],
  },
  {
    id: "print",
    label: "Impression",
    presets: [
      { id: "business-card", name: "Carte de visite", w: 1050, h: 600 },
      { id: "flyer-a5", name: "Flyer A5", w: 559, h: 794 },
      { id: "poster-a3", name: "Affiche A3", w: 1123, h: 1587 },
    ],
  },
];

const QUICK_FORMATS: CreatePreset[] = [
  { id: "quick-ig-post", name: "Publication Instagram", w: 1080, h: 1080 },
  { id: "quick-ig-story", name: "Story", w: 1080, h: 1920 },
  { id: "quick-a4", name: "A4", w: 794, h: 1123 },
  { id: "quick-slides", name: "Présentation 16:9", w: 1920, h: 1080 },
  { id: "quick-card", name: "Carte de visite", w: 1050, h: 600 },
];

const BG_SWATCHES = [
  { name: "Blanc", value: "#ffffff" },
  { name: "Noir", value: "#05080b" },
  { name: "Crème", value: "#f5f2ec" },
  { name: "Ardoise", value: "#0e1a24" },
  { name: "Cyan", value: "#00b4f0" },
];

function toPx(value: number, unit: CreateUnit): number {
  if (unit === "mm") return Math.round(value * PX_PER_MM);
  if (unit === "cm") return Math.round(value * PX_PER_CM);
  return Math.round(value);
}

// Petit apercu du ratio : un rectangle aux bonnes proportions,
// inscrit dans 56 x 40 px.
function ratioBox(w: number, h: number): { width: number; height: number } {
  const scale = Math.min(56 / w, 40 / h);
  return {
    width: Math.max(6, Math.round(w * scale)),
    height: Math.max(6, Math.round(h * scale)),
  };
}

// Ouvre l'editeur sur un design vierge de la taille et du fond donnes.
// Le nom est facultatif : sans lui, l'editeur garde « Design sans titre ».
function openEditorWithSize(w: number, h: number, bg: string, name?: string) {
  const params = new URLSearchParams({ new: "1", w: String(w), h: String(h), bg });
  if (name && name.trim()) params.set("name", name.trim());
  window.location.href = `/tools/portfolio-pdf?${params.toString()}`;
}

function CreateDesignDialog({ onClose }: { onClose: () => void }) {
  const [categoryId, setCategoryId] = useState("social");
  const [presetId, setPresetId] = useState<string | null>("ig-post");
  const [customWidth, setCustomWidth] = useState("1080");
  const [customHeight, setCustomHeight] = useState("1080");
  const [unit, setUnit] = useState<CreateUnit>("px");
  const [orientation, setOrientation] = useState<"portrait" | "paysage">("portrait");
  const [bg, setBg] = useState("#ffffff");
  const [customBg, setCustomBg] = useState("#00b4f0");
  const [name, setName] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const category =
    CREATE_CATEGORIES.find((item) => item.id === categoryId) ?? CREATE_CATEGORIES[0];
  const selectedPreset =
    categoryId === "custom"
      ? null
      : (category.presets.find((preset) => preset.id === presetId) ?? category.presets[0]);

  const customW = Number(customWidth);
  const customH = Number(customHeight);
  const customWpx = toPx(customW, unit);
  const customHpx = toPx(customH, unit);
  const customError =
    categoryId !== "custom"
      ? null
      : !Number.isFinite(customW) || !Number.isFinite(customH) || customW <= 0 || customH <= 0
        ? "Entrez une largeur et une hauteur valides."
        : customWpx > MAX_CREATE_PX || customHpx > MAX_CREATE_PX
          ? `Trop grand : ${MAX_CREATE_PX} px maximum après conversion.`
          : customWpx < 1 || customHpx < 1
            ? "Trop petit : 1 px minimum après conversion."
            : null;

  const baseW = selectedPreset ? selectedPreset.w : customWpx;
  const baseH = selectedPreset ? selectedPreset.h : customHpx;
  const effW = orientation === "paysage" ? Math.max(baseW, baseH) : Math.min(baseW, baseH);
  const effH = orientation === "paysage" ? Math.min(baseW, baseH) : Math.max(baseW, baseH);

  const pickPreset = (preset: CreatePreset) => {
    setPresetId(preset.id);
    setOrientation(preset.w >= preset.h ? "paysage" : "portrait");
  };

  const pickCategory = (id: string) => {
    setCategoryId(id);
    if (id === "custom") {
      setPresetId(null);
      setOrientation(customWpx >= customHpx ? "paysage" : "portrait");
    } else {
      const first = CREATE_CATEGORIES.find((item) => item.id === id)?.presets[0];
      if (first) pickPreset(first);
    }
  };

  // L'orientation echange largeur et hauteur seulement quand le ratio
  // actuel ne correspond pas a l'orientation choisie : pour un
  // prereglage elle inverse les dimensions affichees, pour la taille
  // personnalisee elle echange les deux champs si besoin (jamais a
  // chaque clic).
  const swapOrientation = (next: "portrait" | "paysage") => {
    setOrientation(next);
    if (categoryId === "custom") {
      const w = Number(customWidth);
      const h = Number(customHeight);
      if ((next === "portrait" && w > h) || (next === "paysage" && h > w)) {
        setCustomWidth(customHeight);
        setCustomHeight(customWidth);
      }
    }
  };

  // La saisie manuelle suit le ratio tape : l'orientation, les boutons
  // et le resume restent coherents avec les champs, sans attendre un clic
  // sur Portrait / Paysage.
  const changeCustomWidth = (value: string) => {
    setCustomWidth(value);
    const w = Number(value);
    const h = Number(customHeight);
    if (w > 0 && h > 0) setOrientation(w >= h ? "paysage" : "portrait");
  };
  const changeCustomHeight = (value: string) => {
    setCustomHeight(value);
    const w = Number(customWidth);
    const h = Number(value);
    if (w > 0 && h > 0) setOrientation(w >= h ? "paysage" : "portrait");
  };

  const create = () => {
    if (customError) return;
    openEditorWithSize(effW, effH, bg, name);
  };

  return (
    <div
      className="create-dialog-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="create-dialog" role="dialog" aria-modal="true" aria-label="Créer un design">
        <div className="create-dialog-head">
          <h2>Créer un design</h2>
          <button type="button" className="create-dialog-close" onClick={onClose} aria-label="Fermer">
            ×
          </button>
        </div>

        <div className="create-dialog-tabs" role="tablist" aria-label="Catégories de formats">
          {[...CREATE_CATEGORIES, { id: "custom", label: "Taille personnalisée", presets: [] }].map(
            (item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={categoryId === item.id}
                className={`create-dialog-tab${categoryId === item.id ? " active" : ""}`}
                onClick={() => pickCategory(item.id)}
              >
                {item.label}
              </button>
            ),
          )}
        </div>

        <div className="create-dialog-body">
          {categoryId === "custom" ? (
            <div className="create-custom">
              <div className="create-field">
                <label htmlFor="create-unit">Unité</label>
                <select
                  id="create-unit"
                  value={unit}
                  onChange={(event) => setUnit(event.target.value as CreateUnit)}
                >
                  <option value="px">Pixels (px)</option>
                  <option value="mm">Millimètres (mm)</option>
                  <option value="cm">Centimètres (cm)</option>
                </select>
              </div>
              <div className="create-field-row">
                <div className="create-field">
                  <label htmlFor="create-width">Largeur</label>
                  <input
                    id="create-width"
                    type="number"
                    min={1}
                    value={customWidth}
                    onChange={(event) => changeCustomWidth(event.target.value)}
                  />
                </div>
                <div className="create-field">
                  <label htmlFor="create-height">Hauteur</label>
                  <input
                    id="create-height"
                    type="number"
                    min={1}
                    value={customHeight}
                    onChange={(event) => changeCustomHeight(event.target.value)}
                  />
                </div>
              </div>
              <p className="create-converted">
                {customError
                  ? customError
                  : `Soit ${customWpx} × ${customHpx} px après conversion (96 ppp).`}
              </p>
            </div>
          ) : (
            <div className="create-preset-grid">
              {category.presets.map((preset) => {
                const box = ratioBox(preset.w, preset.h);
                const selected = selectedPreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`create-preset${selected ? " selected" : ""}`}
                    aria-pressed={selected}
                    onClick={() => pickPreset(preset)}
                  >
                    <span className="create-preset-ratio">
                      <span style={{ width: box.width, height: box.height }} />
                    </span>
                    <span className="create-preset-name">{preset.name}</span>
                    <span className="create-preset-dims">
                      {preset.w} × {preset.h} px
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="create-settings">
            <div className="create-field">
              <label htmlFor="create-name">Nom du design</label>
              <input
                id="create-name"
                type="text"
                value={name}
                maxLength={120}
                placeholder="Design sans titre"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="create-field">
              <span className="create-label" id="create-orientation-label">
                Orientation
              </span>
              <div
                className="create-segmented"
                role="group"
                aria-labelledby="create-orientation-label"
              >
                <button
                  type="button"
                  className={orientation === "portrait" ? " active" : ""}
                  aria-pressed={orientation === "portrait"}
                  onClick={() => swapOrientation("portrait")}
                >
                  Portrait
                </button>
                <button
                  type="button"
                  className={orientation === "paysage" ? " active" : ""}
                  aria-pressed={orientation === "paysage"}
                  onClick={() => swapOrientation("paysage")}
                >
                  Paysage
                </button>
              </div>
            </div>
            <div className="create-field">
              <span className="create-label" id="create-bg-label">
                Couleur de fond
              </span>
              <div className="create-swatches" role="group" aria-labelledby="create-bg-label">
                {BG_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.value}
                    type="button"
                    className={`create-swatch${bg === swatch.value ? " selected" : ""}`}
                    style={{ background: swatch.value }}
                    title={swatch.name}
                    aria-label={swatch.name}
                    aria-pressed={bg === swatch.value}
                    onClick={() => setBg(swatch.value)}
                  />
                ))}
                <label className="create-custom-color" title="Couleur personnalisée">
                  <input
                    type="color"
                    value={customBg}
                    aria-label="Couleur de fond personnalisée"
                    onChange={(event) => {
                      setCustomBg(event.target.value);
                      setBg(event.target.value);
                    }}
                  />
                  <span style={{ background: customBg }} aria-hidden="true" />
                  Personnalisée
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="create-dialog-foot">
          <p className="create-summary">
            {effW} × {effH} px
            {selectedPreset ? ` · ${selectedPreset.name}` : " · Taille personnalisée"}
            {orientation === "paysage" ? " · Paysage" : " · Portrait"}
          </p>
          <button
            type="button"
            className="create-submit"
            disabled={customError !== null}
            onClick={create}
          >
            Créer
          </button>
        </div>
      </div>
    </div>
  );
}

// Retour a la ligne d'un texte a la largeur de sa zone (comme Fabric le
// fait dans l'editeur) : sans cela, le SVG affiche le texte sur une seule
// ligne qui depasse de la miniature.
function wrapText(text: string, fontSize: number, maxWidth: number): string[] {
  const charWidth = fontSize * 0.52;
  const lines: string[] = [];
  for (const rawLine of String(text || "").split("\n")) {
    let line = "";
    for (const word of rawLine.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length * charWidth <= maxWidth || !line) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

// Miniature fidele d'un modele : les objets du modele dessines en SVG a
// l'echelle (viewBox = dimensions de la page). Les formes et les textes
// sont les vrais objets du modele, pas une image d'illustration.
function TemplateThumb({ template }: { template: AtelierTemplate }) {
  const page = template.pages?.[0];
  if (!page) return <div className="atelier-home-thumb-empty" aria-hidden="true" />;
  const w = page.width || 1080;
  const h = page.height || 1080;
  const objects = (page.objects || []).slice(0, 10);
  const fillOf = (value: string | null | undefined) =>
    typeof value === "string" && value ? value : "#cccccc";
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="atelier-home-thumb-svg"
      role="img"
      aria-label={template.name}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect x={0} y={0} width={w} height={h} fill={page.background || "#ffffff"} />
      {objects.map((object, index) => {
        const left = object.left || 0;
        const top = object.top || 0;
        const width = object.width || 0;
        const height = object.height || 0;
        if (object.type === "rect") {
          return (
            <rect
              key={index}
              x={left}
              y={top}
              width={width}
              height={height}
              rx={object.rx || 0}
              ry={object.ry || 0}
              fill={fillOf(object.fill)}
            />
          );
        }
        if (object.type === "circle") {
          const rx = object.rx || width / 2;
          const ry = object.ry || height / 2;
          return (
            <ellipse
              key={index}
              cx={left + rx}
              cy={top + ry}
              rx={rx}
              ry={ry}
              fill={fillOf(object.fill)}
            />
          );
        }
        if (object.type === "triangle") {
          return (
            <polygon
              key={index}
              points={`${left + width / 2},${top} ${left + width},${top + height} ${left},${top + height}`}
              fill={fillOf(object.fill)}
            />
          );
        }
        if (object.type === "line") {
          return (
            <line
              key={index}
              x1={left + (object.x1 || 0)}
              y1={top + (object.y1 || 0)}
              x2={left + (object.x2 || width)}
              y2={top + (object.y2 || 0)}
              stroke={fillOf(object.stroke)}
              strokeWidth={object.strokeWidth || 2}
            />
          );
        }
        if (object.type === "textbox" || object.type === "i-text" || object.type === "text") {
          const fontSize = object.fontSize || 32;
          const lines = wrapText(object.text || "", fontSize, object.width || w);
          return (
            <text
              key={index}
              x={left}
              y={top + fontSize}
              fontSize={fontSize}
              fill={fillOf(object.fill)}
              fontFamily={object.fontFamily || "Manrope, sans-serif"}
              fontWeight={object.fontWeight || "normal"}
            >
              {lines.map((line, lineIndex) => (
                <tspan key={lineIndex} x={left} dy={lineIndex === 0 ? 0 : fontSize * 1.2}>
                  {line}
                </tspan>
              ))}
            </text>
          );
        }
        if ((object.type === "polygon" || object.type === "star" || object.type === "arrow") && object.points?.length) {
          const points = object.points
            .map((point) => `${left + width / 2 + point.x},${top + height / 2 + point.y}`)
            .join(" ");
          return <polygon key={index} points={points} fill={fillOf(object.fill)} />;
        }
        return null;
      })}
    </svg>
  );
}

export default function AtelierHome() {
  const [designs, setDesigns] = useState<AtelierDesign[] | null>(null);
  const [templates, setTemplates] = useState<AtelierTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("Tout");
  const [showAllDesigns, setShowAllDesigns] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [designsResponse, templatesResponse] = await Promise.all([
          fetch("/api/atelier/projects"),
          fetch("/api/atelier/templates"),
        ]);
        if (!designsResponse.ok) throw new Error("Impossible de charger vos designs.");
        if (!templatesResponse.ok) throw new Error("Impossible de charger les modèles.");
        const [designsData, templatesData] = await Promise.all([
          designsResponse.json(),
          templatesResponse.json(),
        ]);
        if (cancelled) return;
        setDesigns(Array.isArray(designsData) ? designsData : []);
        setTemplates(Array.isArray(templatesData) ? templatesData : []);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Chargement impossible.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const needle = query.trim().toLowerCase();
  const visibleDesigns = useMemo(
    () => (designs || []).filter((design) => !needle || design.name.toLowerCase().includes(needle)),
    [designs, needle],
  );
  const shownDesigns = showAllDesigns ? visibleDesigns : visibleDesigns.slice(0, 8);
  // Categories reelles des modeles, dans leur ordre d'apparition :
  // rien n'est invente, la liste suit les modeles presents.
  const categories = useMemo(() => {
    const seen: string[] = [];
    for (const template of templates || []) {
      const value = (template.category || "").trim();
      if (value && !seen.includes(value)) seen.push(value);
    }
    return seen;
  }, [templates]);
  const visibleTemplates = useMemo(
    () =>
      (templates || []).filter(
        (template) =>
          (!needle ||
            template.name.toLowerCase().includes(needle) ||
            (template.category || "").toLowerCase().includes(needle)) &&
          (category === "Tout" || (template.category || "") === category),
      ),
    [templates, needle, category],
  );

  const formatRelative = (value?: string) => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 0) return "Modifié à l’instant";
    const minute = 60_000;
    const hour = 3_600_000;
    const day = 86_400_000;
    if (diffMs < minute) return "Modifié à l’instant";
    if (diffMs < hour) {
      const n = Math.floor(diffMs / minute);
      return `Modifié il y a ${n} min`;
    }
    if (diffMs < day) {
      const n = Math.floor(diffMs / hour);
      return `Modifié il y a ${n} h`;
    }
    if (diffMs < 2 * day) return "Modifié hier";
    if (diffMs < 7 * day) {
      const n = Math.floor(diffMs / day);
      return `Modifié il y a ${n} j`;
    }
    if (diffMs < 30 * day) {
      const n = Math.floor(diffMs / (7 * day));
      return `Modifié il y a ${n} sem`;
    }
    if (diffMs < 365 * day) {
      const n = Math.floor(diffMs / (30 * day));
      return `Modifié il y a ${n} mois`;
    }
    const n = Math.floor(diffMs / (365 * day));
    return `Modifié il y a ${n} an${n > 1 ? "s" : ""}`;
  };

  return (
    <div className="atelier-home-scope">
      <div className="atelier-home">
        <header className="atelier-home-hero">
          <p className="atelier-home-eyebrow">Atelier</p>
          <h1>Créez vos designs</h1>
          <p className="atelier-home-subtitle">
            Ouvrez un design pour le modifier, ou partez d&apos;un modèle.
          </p>
          <div className="atelier-home-actions">
            <button type="button" className="atelier-home-create" onClick={() => setCreateOpen(true)}>
              ＋ Créer un design
            </button>
            <input
              className="atelier-home-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Rechercher un design ou un modèle…"
              aria-label="Rechercher un design ou un modèle"
            />
          </div>
        </header>

        <section className="atelier-home-quick" aria-labelledby="atelier-home-quick-title">
          <h2 id="atelier-home-quick-title">Vous pourriez essayer</h2>
          <div className="atelier-home-quick-row">
            {QUICK_FORMATS.map((format) => {
              const box = ratioBox(format.w, format.h);
              return (
                <button
                  key={format.id}
                  type="button"
                  className="atelier-home-quick-card"
                  onClick={() => openEditorWithSize(format.w, format.h, "#ffffff")}
                >
                  <span className="atelier-home-quick-ratio">
                    <span style={{ width: box.width, height: box.height }} />
                  </span>
                  <span className="atelier-home-quick-name">{format.name}</span>
                  <span className="atelier-home-quick-dims">
                    {format.w} × {format.h} px
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {error ? (
          <p className="atelier-home-error" role="alert">
            {error}{" "}
            <button type="button" onClick={() => window.location.reload()}>
              Réessayer
            </button>
          </p>
        ) : null}

        <section className="atelier-home-section" aria-labelledby="atelier-home-designs-title">
          <div className="atelier-home-section-head">
            <h2 id="atelier-home-designs-title">Continuez à créer</h2>
            {visibleDesigns.length > 8 ? (
              <button
                type="button"
                className="atelier-home-show-all"
                onClick={() => setShowAllDesigns((value) => !value)}
              >
                {showAllDesigns ? "Afficher moins" : "Afficher tout"}
              </button>
            ) : null}
          </div>
          {designs === null ? (
            <p className="atelier-home-muted">Chargement de vos designs…</p>
          ) : visibleDesigns.length === 0 ? (
            <div className="atelier-home-empty">
              <p>
                {needle
                  ? "Aucun design ne correspond à cette recherche."
                  : "Aucun design pour l'instant. Votre premier design commence ici."}
              </p>
              {!needle ? (
                <button
                  type="button"
                  className="atelier-home-create"
                  onClick={() => setCreateOpen(true)}
                >
                  ＋ Créer un design
                </button>
              ) : null}
            </div>
          ) : (
            <div className="atelier-home-grid">
              {shownDesigns.map((design) => (
                <a
                  key={design.id}
                  className="atelier-home-card"
                  href={`/tools/portfolio-pdf?project=${encodeURIComponent(design.id)}`}
                >
                  <span
                    className="atelier-home-thumb"
                    style={
                      design.width && design.height
                        ? { aspectRatio: `${design.width} / ${design.height}` }
                        : undefined
                    }
                  >
                    {design.thumbnail ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={design.thumbnail} alt="" loading="lazy" />
                    ) : (
                      <span className="atelier-home-thumb-letter" aria-hidden="true">
                        {(design.name || "D").charAt(0).toUpperCase()}
                      </span>
                    )}
                  </span>
                  <span className="atelier-home-card-name">{design.name || "Design sans titre"}</span>
                  <span className="atelier-home-card-meta">
                    {design.width && design.height ? `${design.width} × ${design.height} px` : ""}
                    {design.width && design.height && design.updatedAt ? " · " : ""}
                    {formatRelative(design.updatedAt)}
                  </span>
                </a>
              ))}
            </div>
          )}
        </section>

        <section className="atelier-home-section" aria-labelledby="atelier-home-templates-title">
          <div className="atelier-home-section-head">
            <h2 id="atelier-home-templates-title">Modèles</h2>
          </div>
          {categories.length > 1 ? (
            <div className="atelier-home-categories" role="group" aria-label="Catégories de modèles">
              {["Tout", ...categories].map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`atelier-home-chip${category === value ? " active" : ""}`}
                  onClick={() => setCategory(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          ) : null}
          {templates === null ? (
            <p className="atelier-home-muted">Chargement des modèles…</p>
          ) : visibleTemplates.length === 0 ? (
            <p className="atelier-home-muted">Aucun modèle ne correspond à cette recherche.</p>
          ) : (
            <div className="atelier-home-grid">
              {visibleTemplates.map((template) => {
                const page = template.pages?.[0];
                return (
                  <a
                    key={template.id}
                    className="atelier-home-card"
                    href={`/tools/portfolio-pdf?template=${encodeURIComponent(template.id)}`}
                  >
                    <span
                      className="atelier-home-thumb"
                      style={page ? { aspectRatio: `${page.width || 1080} / ${page.height || 1080}` } : undefined}
                    >
                      <TemplateThumb template={template} />
                    </span>
                    <span className="atelier-home-card-name">{template.name}</span>
                    <span className="atelier-home-card-meta">
                      {template.category || ""}
                      {template.category && page ? " · " : ""}
                      {page ? `${page.width} × ${page.height} px` : ""}
                    </span>
                  </a>
                );
              })}
            </div>
          )}
        </section>
      </div>
      {createOpen ? <CreateDesignDialog onClose={() => setCreateOpen(false)} /> : null}
    </div>
  );
}
