"use client";

import { useState } from "react";
import { Eye, X } from "lucide-react";
import { ROOM_MODELS, roomLayouts, type RoomModelId } from "@/lib/rooms";
import { galleryLabel } from "@/lib/gallery-names";
import { useLocale, useT } from "@/lib/i18n";
import { useGalleryNames } from "@/lib/use-gallery-names";
import { useHiddenRoomLayouts } from "@/lib/use-hidden-room-layouts";

// Create-exhibition dialog (feature 7): nearly full-screen, so the
// Create button stays visible in the footer while only the room list
// scrolls. The title is mandatory: submitting without one shows a red
// alert in the window (the native `required` bubble is off on purpose,
// so the alert is the one the visitor sees). Clicking a room opens a
// preview popup — big image, description, dimensions — with a "Use
// this room" button that selects it. The first card is the Blank Room:
// an empty white room to build entirely from scratch in the editor.
// The model only seeds the first room — rooms can still be added in
// the editor afterwards.
export default function ExhibitionCreateDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (title: string, model: RoomModelId) => Promise<void>;
}) {
  const t = useT();
  const { locale } = useLocale();
  // Gallery names in the visitor's language (admin renames included).
  const nameOverrides = useGalleryNames();
  const [title, setTitle] = useState("");
  const [model, setModel] = useState<RoomModelId>("sunlight");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState(false);
  const [previewModel, setPreviewModel] = useState<RoomModelId | null>(null);
  const trimmed = title.trim();

  // Models the owner hid in the admin are not offered. The selection
  // follows the first visible model if the chosen one is hidden.
  const hidden = useHiddenRoomLayouts();
  const visibleModels = ROOM_MODELS.filter((candidate) => !hidden.has(candidate.layout));
  const effectiveModel = visibleModels.some((candidate) => candidate.id === model)
    ? model
    : (visibleModels[0]?.id ?? "sunlight");

  // Room names in the visitor's language (admin renames included).
  // The cards show the room's real image and its name only, no
  // description — the description lives in the preview popup.
  const modelName: Record<RoomModelId, string> = {
    blank: galleryLabel("blank", locale, nameOverrides),
    sunlight: galleryLabel("sunlight", locale, nameOverrides),
    serpentine: galleryLabel("serpentine", locale, nameOverrides),
    vitrine: galleryLabel("vitrine", locale, nameOverrides),
    loft: galleryLabel("loft", locale, nameOverrides),
    halle: galleryLabel("halle", locale, nameOverrides),
    arche: galleryLabel("arche", locale, nameOverrides),
    musee: galleryLabel("musee", locale, nameOverrides),
    "claire-voie": galleryLabel("claire-voie", locale, nameOverrides),
    parquet: galleryLabel("parquet", locale, nameOverrides),
    verriere: galleryLabel("verriere", locale, nameOverrides),
    pavillon: galleryLabel("pavillon", locale, nameOverrides),
    classique: galleryLabel("classique", locale, nameOverrides),
    "atrium-blanc": galleryLabel("atrium-blanc", locale, nameOverrides),
    patio: galleryLabel("patio", locale, nameOverrides),
    escalier: galleryLabel("escalier", locale, nameOverrides),
    "salles-vertes": galleryLabel("salles-vertes", locale, nameOverrides),
    "couloir-sombre": galleryLabel("couloir-sombre", locale, nameOverrides),
    "couloir-dore": galleryLabel("couloir-dore", locale, nameOverrides),
    voutes: galleryLabel("voutes", locale, nameOverrides),
    courbes: galleryLabel("courbes", locale, nameOverrides),
    "atrium-lattes": galleryLabel("atrium-lattes", locale, nameOverrides),
  };

  // Room descriptions, shown in the preview popup only.
  const modelDesc: Record<RoomModelId, string> = {
    blank: t("create", "modelBlankDesc"),
    sunlight: t("create", "modelSunlightDesc"),
    serpentine: t("create", "modelSerpentineDesc"),
    vitrine: t("create", "modelVitrineDesc"),
    loft: t("create", "modelLoftDesc"),
    halle: t("create", "modelHalleDesc"),
    arche: t("create", "modelArcheDesc"),
    musee: t("create", "modelMuseeDesc"),
    "claire-voie": t("create", "modelClaireVoieDesc"),
    parquet: t("create", "modelParquetDesc"),
    verriere: t("create", "modelVerriereDesc"),
    pavillon: t("create", "modelPavillonDesc"),
    classique: t("create", "modelClassiqueDesc"),
    "atrium-blanc": t("create", "modelAtriumBlancDesc"),
    patio: t("create", "modelPatioDesc"),
    escalier: t("create", "modelEscalierDesc"),
    "salles-vertes": t("create", "modelSallesVertesDesc"),
    "couloir-sombre": t("create", "modelCouloirSombreDesc"),
    "couloir-dore": t("create", "modelCouloirDoreDesc"),
    voutes: t("create", "modelVoutesDesc"),
    courbes: t("create", "modelCourbesDesc"),
    "atrium-lattes": t("create", "modelAtriumLattesDesc"),
  };

  const preview = previewModel
    ? visibleModels.find((candidate) => candidate.id === previewModel) ?? null
    : null;
  const previewLayout = preview ? roomLayouts[preview.layout] : null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!trimmed) {
      setTitleError(true);
      setError(t("create", "titleRequired"));
      return;
    }
    setCreating(true);
    setTitleError(false);
    setError(null);
    try {
      await onCreate(trimmed, effectiveModel);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("create", "titleRequired"));
      setCreating(false);
    }
  }

  return (
    <div className="create-dialog-overlay" role="presentation" onClick={onClose}>
      <div
        className="create-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("create", "createExhibition")}
        onClick={(event) => event.stopPropagation()}
      >
        <form onSubmit={submit} className="create-dialog-form">
          <div className="create-dialog-head">
            <h2 className="create-dialog-title">{t("create", "createExhibition")}</h2>
          </div>
          <div className="create-dialog-body">
            <label className="create-dialog-label" htmlFor="create-exhibition-title">
              {t("create", "exhibitionTitle")} *
            </label>
            <input
              id="create-exhibition-title"
              className={`create-dialog-input${titleError ? " create-dialog-input-error" : ""}`}
              type="text"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (titleError) {
                  setTitleError(false);
                  setError(null);
                }
              }}
              placeholder={t("create", "titlePlaceholder")}
              autoFocus
              aria-required="true"
              aria-invalid={titleError}
            />
            {error && (
              <p className="create-dialog-error" role="alert">
                {error}
              </p>
            )}
            <fieldset className="create-dialog-models">
              <legend>{t("create", "chooseModel")}</legend>
              <div className="create-dialog-model-grid">
                {visibleModels.map((candidate) => (
                  <button
                    type="button"
                    key={candidate.id}
                    className={`create-dialog-model ${effectiveModel === candidate.id ? "create-dialog-model-selected" : ""}${candidate.id === "blank" ? " create-dialog-model-blank" : ""}`}
                    onClick={() => setPreviewModel(candidate.id)}
                    aria-label={`${modelName[candidate.id]} — ${t("create", "preview")}`}
                  >
                    {/* The room's real entrance capture (public/gallery-thumbnails/<id>.jpg, taken from the room's entrance in 3D), one image per model, same files the galleries catalogue uses. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/gallery-thumbnails/${candidate.id}.jpg`}
                      alt={`${modelName[candidate.id]} entrance view`}
                      width={640}
                      height={240}
                      className="create-dialog-model-image"
                      loading="lazy"
                    />
                    {candidate.id === "blank" && (
                      <span className="create-dialog-model-badge">{t("create", "fromScratch")}</span>
                    )}
                    <span className="create-dialog-model-preview" aria-hidden="true">
                      <Eye size={13} />
                    </span>
                    <span className="create-dialog-model-name">{modelName[candidate.id]}</span>
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
          <div className="create-dialog-actions">
            <button type="button" className="create-dialog-cancel" onClick={onClose} disabled={creating}>
              {t("common", "cancel")}
            </button>
            <button
              type="submit"
              className="create-dialog-submit"
              disabled={creating}
            >
              {creating ? t("create", "creating") : t("create", "create")}
            </button>
          </div>
        </form>
      </div>

      {preview && previewLayout && (
        <div
          className="room-preview-overlay"
          role="presentation"
          onClick={() => setPreviewModel(null)}
        >
          <div
            className="room-preview"
            role="dialog"
            aria-modal="true"
            aria-label={modelName[preview.id]}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="room-preview-close"
              onClick={() => setPreviewModel(null)}
              aria-label={t("common", "close")}
            >
              <X size={18} />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/gallery-thumbnails/${preview.id}.jpg`}
              alt={`${modelName[preview.id]} entrance view`}
              width={640}
              height={240}
              className="room-preview-image"
            />
            <h3 className="room-preview-title">{modelName[preview.id]}</h3>
            <p className="room-preview-desc">{modelDesc[preview.id]}</p>
            <p className="room-preview-dims">
              {previewLayout.width} × {previewLayout.depth} m · H {previewLayout.height} m
            </p>
            <div className="room-preview-actions">
              <button
                type="button"
                className="room-preview-cancel"
                onClick={() => setPreviewModel(null)}
              >
                {t("common", "cancel")}
              </button>
              <button
                type="button"
                className="room-preview-use"
                onClick={() => {
                  setModel(preview.id);
                  setPreviewModel(null);
                }}
              >
                {t("create", "useThisRoom")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
