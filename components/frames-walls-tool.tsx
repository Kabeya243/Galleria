"use client";

import { useState } from "react";
import FrameStudio, { type FrameStudioArtwork } from "@/components/frame-studio";
import LibraryPicker, { type LibraryPickerWork } from "@/components/library-picker";
import MockupStudio from "@/components/mockup-studio";
import { useT } from "@/lib/i18n";

// Frames & Art on Walls: the merged tool. One tool, two views sharing the
// same artworks:
//   (1) Frames: pick an artwork, pick a realistic frame (the real
//       moulding photo, not a flat motif), customise width, matboard and
//       glass, compare up to 4 frames, and save the frame to the artwork.
//   (2) Art on Walls: pick an artwork and one of the 10 real wall
//       photos, place the framed artwork on the wall, and export.
// Both views stay mounted and are only hidden, so a chosen frame, a wall
// and a placement all survive switching views. The old routes
// /tools/frame-studio and /tools/mockup-studio redirect here.
//
// The artwork list starts from the exhibition works the server sent,
// and the library picker can add any work from "Mes œuvres", including
// a fresh upload (registered in the library first), so a work does not
// need to hang in an exhibition before it can be framed or hung here.
// A picked work is selected in both views at once.
export default function FramesWallsTool({
  artworks,
  initialArtworkId,
  initialView,
  artistName,
}: {
  artworks: FrameStudioArtwork[];
  initialArtworkId?: string;
  initialView?: "frames" | "walls";
  artistName?: string;
}) {
  const t = useT();
  const [view, setView] = useState<"frames" | "walls">(initialView ?? "frames");
  // The artworks live here so a frame saved in the Frames tab reaches
  // the Art on Walls tab live (bug 6): the server prop is frozen, so
  // without this state the wall view kept the old frame until reload.
  const [liveArtworks, setLiveArtworks] = useState(artworks);
  // The last library pick, with a nonce so picking the same work again
  // still reselects it in both views.
  const [externalPick, setExternalPick] = useState<{ id: string; nonce: number } | null>(null);
  const handleFrameSaved = (artworkId: string, frame: string) => {
    setLiveArtworks((current) =>
      current.map((a) => (a.id === artworkId ? { ...a, frame } : a)),
    );
  };

  function handleLibraryPick(work: LibraryPickerWork) {
    const existing = liveArtworks.find(
      (a) => a.id === work.id || a.libraryWorkId === work.id || (work.imageUrl && a.imageUrl === work.imageUrl),
    );
    if (existing) {
      setExternalPick({ id: existing.id, nonce: Date.now() });
      return;
    }
    const artwork: FrameStudioArtwork = {
      id: work.id,
      title: work.title,
      medium: work.medium,
      dimensions: work.dimensions,
      year: work.year,
      color: "#e8e2d5",
      accent: "#c9b896",
      imageUrl: work.imageUrl,
      exhibitionId: "",
      exhibitionTitle: "My artworks",
      frame: work.frame || "wood",
      libraryWorkId: work.id,
    };
    setLiveArtworks((current) => [artwork, ...current]);
    setExternalPick({ id: artwork.id, nonce: Date.now() });
  }

  // A work added from inside the Art on Walls view: register it in the
  // shared list so the Frames tab can frame it, without reselecting
  // anything (the wall already hung it as an extra piece).
  function handleLibraryAdd(work: LibraryPickerWork) {
    setLiveArtworks((current) => {
      if (current.some((a) => a.id === work.id || a.libraryWorkId === work.id)) return current;
      return [
        {
          id: work.id,
          title: work.title,
          medium: work.medium,
          dimensions: work.dimensions,
          year: work.year,
          color: "#e8e2d5",
          accent: "#c9b896",
          imageUrl: work.imageUrl,
          exhibitionId: "",
          exhibitionTitle: "My artworks",
          frame: work.frame || "wood",
          libraryWorkId: work.id,
        },
        ...current,
      ];
    });
  }

  return (
    <div>
      <style>{`
        .fw-tabs { display: flex; gap: 8px; margin: 0 0 16px; flex-wrap: wrap; align-items: center; }
        .fw-tab { border: 1px solid var(--border); background: var(--surface-3); color: var(--ink); border-radius: 999px; padding: 8px 16px; font-size: 12px; font-weight: 600; cursor: pointer; }
        .fw-tab[aria-selected="true"] { background: var(--ink); color: var(--surface-3); border-color: var(--ink); }
        .fw-steps { display: flex; gap: 8px; flex-wrap: wrap; margin: 0 0 14px; }
        .fw-step { display: inline-flex; align-items: center; gap: 7px; border: 1px solid var(--border); background: var(--surface-3); color: var(--ink); border-radius: 999px; padding: 6px 13px 6px 7px; font-size: 12px; font-weight: 600; }
        .fw-step b { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 999px; background: var(--ink); color: var(--surface-3); font-size: 11px; }
        .fw-step[data-active="true"] { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
        .fw-intro { margin: 0 0 16px; color: var(--muted); font-size: 12px; line-height: 1.7; max-width: 720px; }
        .fw-empty { border: 1px solid var(--border); border-radius: 12px; padding: 28px 22px; max-width: 640px; }
        .fw-empty strong { display: block; font-size: 15px; margin: 0 0 8px; }
        .fw-empty p { margin: 0 0 16px; color: var(--muted); font-size: 12.5px; line-height: 1.7; }
      `}</style>
      <p className="fw-intro">{t("framesWallsTool", "intro")}</p>
      <div className="fw-steps" aria-label="Steps">
        <span className="fw-step" data-active={view === "frames"}><b>1</b>{t("framesWallsTool", "step1")}</span>
        <span className="fw-step" data-active={view === "frames"}><b>2</b>{t("framesWallsTool", "step2")}</span>
        <span className="fw-step" data-active={view === "walls"}><b>3</b>{t("framesWallsTool", "step3")}</span>
      </div>
      {liveArtworks.length === 0 ? (
        <div className="fw-empty">
          <strong>No artworks yet.</strong>
          <p>
            Choose a work from your library, or add a new one here. It is saved to your library first, then you can
            frame it and hang it on a wall.
          </p>
          <LibraryPicker media="image" allowUpload artistName={artistName} onPick={handleLibraryPick} />
        </div>
      ) : (
        <>
          <div className="fw-tabs" role="tablist" aria-label="Frames and Art on Walls views">
            <button
              type="button"
              role="tab"
              aria-selected={view === "frames"}
              className="fw-tab"
              onClick={() => setView("frames")}
            >
              {t("framesWallsTool", "framesTab")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "walls"}
              className="fw-tab"
              onClick={() => setView("walls")}
            >
              {t("framesWallsTool", "wallsTab")}
            </button>
            <LibraryPicker media="image" allowUpload artistName={artistName} onPick={handleLibraryPick} />
          </div>

          <div role="tabpanel" aria-label="Frames" style={{ display: view === "frames" ? "" : "none" }}>
            <FrameStudio
              artworks={liveArtworks}
              initialArtworkId={initialArtworkId}
              externalPick={externalPick}
              onFrameSaved={handleFrameSaved}
            />
          </div>
          <div role="tabpanel" aria-label="Art on Walls" style={{ display: view === "walls" ? "" : "none" }}>
            <MockupStudio
              initialArtworkId={initialArtworkId}
              externalPick={externalPick}
              artistName={artistName}
              onAddLibraryWork={handleLibraryAdd}
              artworks={liveArtworks.map((a) => ({
                id: a.id,
                title: a.title,
                medium: a.medium,
                dimensions: a.dimensions,
                year: a.year,
                color: a.color,
                accent: a.accent,
                imageUrl: a.imageUrl,
                exhibitionTitle: a.exhibitionTitle,
                frame: a.frame,
                libraryOnly: !!a.libraryWorkId,
              }))}
            />
          </div>
        </>
      )}
    </div>
  );
}
