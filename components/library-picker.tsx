"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { uploadFileToR2 } from "@/lib/direct-upload";
import { useT } from "@/lib/i18n";

// Shared picker for the artist's library ("Mes œuvres"), used by the
// tools so every tool can reach every work, not only the works that
// hang in an exhibition. It loads GET /api/library lazily, the first
// time it is opened, and caches the answer at module level for the
// rest of the session: the read triggers the library backfill on the
// server, so tools must not refetch it on every open. A fresh upload
// goes to R2 first, then POST /api/library registers it (deduplicated
// by image URL), so the new work is available in every other tool at
// once. This file is client safe: it never imports the database or
// lib/library.ts, the work type below mirrors LibraryWorkItem.

export type LibraryPickerWork = {
  id: string;
  title: string;
  artist: string;
  year: string;
  medium: string;
  dimensions: string;
  description: string;
  imageUrl: string | null;
  videoUrl: string | null;
  sculptureUrl: string | null;
  frame: string;
  palette: string[] | null;
  tags: string[] | null;
  altText: string | null;
  createdAt: string;
  exhibitionIds: string[];
};

let cachedWorks: LibraryPickerWork[] | null = null;
let pendingFetch: Promise<LibraryPickerWork[]> | null = null;

/** The library, fetched once per session unless forced. */
export function fetchLibraryWorks(force = false): Promise<LibraryPickerWork[]> {
  if (!force && cachedWorks) return Promise.resolve(cachedWorks);
  if (!force && pendingFetch) return pendingFetch;
  pendingFetch = (async () => {
    const response = await fetch("/api/library");
    const text = await response.text();
    let result: { works?: LibraryPickerWork[]; error?: string } = {};
    try {
      result = text ? (JSON.parse(text) as typeof result) : {};
    } catch {
      result = {};
    }
    if (!response.ok || !Array.isArray(result.works)) {
      throw new Error(result.error ?? "Could not load your artworks.");
    }
    cachedWorks = result.works;
    return cachedWorks;
  })();
  // A failed load must not poison the cache: the next open retries.
  pendingFetch.catch(() => {
    pendingFetch = null;
  });
  return pendingFetch;
}

/** Put a work that was just registered at the head of the cache. */
export function rememberLibraryWork(work: LibraryPickerWork): void {
  if (!cachedWorks) return;
  cachedWorks = [
    work,
    ...cachedWorks.filter(
      (item) => item.id !== work.id && (!work.imageUrl || item.imageUrl !== work.imageUrl),
    ),
  ];
}

export type LibraryUploadFields = {
  title: string;
  artist?: string;
  year?: string;
  medium?: string;
  dimensions?: string;
  description?: string;
  frame?: string;
};

// Upload one image to R2 (direct when heavy, server proxy when small,
// the same recipe as the certificate tool) and register it in the
// library. Returns the library work, ready to hand to onPick.
export async function uploadAndRegisterLibraryWork(
  file: File,
  fields: LibraryUploadFields,
  onProgress?: (percent: number) => void,
): Promise<LibraryPickerWork> {
  const proxyUpload = async (): Promise<string> => {
    const body = new FormData();
    body.set("file", file);
    const response = await fetch("/api/uploads/r2", { method: "POST", body });
    const text = await response.text();
    let result: { error?: string; url?: string } = {};
    try {
      result = text ? (JSON.parse(text) as typeof result) : {};
    } catch {
      result = {};
    }
    if (!response.ok || !result.url) {
      throw new Error(result.error ?? "Could not upload this image.");
    }
    return result.url;
  };
  const imageUrl = await uploadFileToR2(file, "image", proxyUpload, onProgress);
  const response = await fetch("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: fields.title.trim(),
      artist: fields.artist?.trim() ?? "",
      year: fields.year?.trim() ?? "",
      medium: fields.medium?.trim() ?? "",
      dimensions: fields.dimensions?.trim() ?? "",
      description: fields.description?.trim() ?? "",
      frame: fields.frame?.trim() ?? "",
      imageUrl,
    }),
  });
  const text = await response.text();
  let result: { work?: LibraryPickerWork; error?: string } = {};
  try {
    result = text ? (JSON.parse(text) as typeof result) : {};
  } catch {
    result = {};
  }
  if (!response.ok || !result.work) {
    throw new Error(result.error ?? "Could not save this artwork.");
  }
  rememberLibraryWork(result.work);
  return result.work;
}

export default function LibraryPicker({
  onPick,
  media = "image",
  allowUpload = false,
  artistName,
  buttonLabel,
  inline = false,
}: {
  onPick: (work: LibraryPickerWork) => void;
  // "image" lists only works with an image. "any" also lists video
  // and 3D sculpture works, with a badge on the card.
  media?: "image" | "any";
  allowUpload?: boolean;
  artistName?: string;
  buttonLabel?: string;
  // Render the panel in place instead of behind a trigger button.
  inline?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(inline);
  const [tab, setTab] = useState<"library" | "upload">("library");
  const [works, setWorks] = useState<LibraryPickerWork[] | null>(cachedWorks);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [year, setYear] = useState("");
  const [medium, setMedium] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setLoadError(null);
    try {
      setWorks(await fetchLibraryWorks(force));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t("library", "couldNotLoad"));
    } finally {
      setLoading(false);
    }
    // t is stable enough for this message; loading is driven by open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lazy load: only when the picker is first shown.
  useEffect(() => {
    if (open && works === null && !loading && !loadError) void load();
  }, [open, works, loading, loadError, load]);

  // Escape closes the modal form.
  useEffect(() => {
    if (!open || inline) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, inline]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const visible = useMemo(() => {
    const list = (works ?? []).filter((work) =>
      media === "image" ? Boolean(work.imageUrl) : true,
    );
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((work) =>
      [work.title, work.artist, work.year, work.medium, work.dimensions, ...(work.tags ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [works, media, query]);

  function pick(work: LibraryPickerWork) {
    onPick(work);
    if (!inline) setOpen(false);
  }

  function chooseFile(next: File | undefined) {
    if (!next) return;
    setFile(next);
    setUploadError(null);
    setPreviewUrl(URL.createObjectURL(next));
    if (!title.trim()) setTitle(next.name.replace(/\.[^.]+$/, ""));
  }

  async function submitUpload() {
    if (uploading) return;
    if (!file) {
      setUploadError(t("library", "chooseImageFirst"));
      return;
    }
    if (!title.trim()) {
      setUploadError(t("libraryPicker", "titleRequired"));
      return;
    }
    setUploading(true);
    setUploadError(null);
    setProgress(null);
    try {
      const work = await uploadAndRegisterLibraryWork(
        file,
        { title, artist: artistName, year, medium, dimensions },
        setProgress,
      );
      setWorks((current) =>
        current ? [work, ...current.filter((item) => item.id !== work.id)] : [work],
      );
      setFile(null);
      setPreviewUrl(null);
      setTitle("");
      setYear("");
      setMedium("");
      setDimensions("");
      if (fileRef.current) fileRef.current.value = "";
      pick(work);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : t("library", "couldNotUpload"));
    } finally {
      setUploading(false);
      setProgress(null);
    }
  }

  const panel = (
    <div className="lp-panel" role={inline ? undefined : "dialog"} aria-modal={inline ? undefined : true} aria-label={t("library", "title")}>
      <div className="lp-head">
        <div>
          <h3 className="lp-title">{t("library", "title")}</h3>
          <p className="lp-subtitle">
            {t("libraryPicker", allowUpload ? "subtitleWithUpload" : "subtitle")}
          </p>
        </div>
        {!inline && (
          <button type="button" className="lp-close" aria-label={t("common", "close")} onClick={() => setOpen(false)}>
            ×
          </button>
        )}
      </div>

      {allowUpload && (
        <div className="lp-tabs" role="tablist" aria-label={t("library", "title")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "library"}
            className="lp-tab"
            onClick={() => setTab("library")}
          >
            {t("library", "title")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "upload"}
            className="lp-tab"
            onClick={() => setTab("upload")}
          >
            {t("library", "addArtwork")}
          </button>
        </div>
      )}

      {tab === "library" || !allowUpload ? (
        <>
          <input
            className="lp-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("library", "searchPlaceholder")}
            aria-label={t("library", "searchAria")}
          />
          <div className="lp-body">
            {loading && works === null && <p className="lp-note">{t("common", "loading")}</p>}
            {loadError && (
              <p className="lp-error" role="alert">
                {loadError}{" "}
                <button type="button" className="lp-retry" onClick={() => void load(true)}>
                  {t("libraryPicker", "retry")}
                </button>
              </p>
            )}
            {!loading && !loadError && works !== null && visible.length === 0 && (
              <p className="lp-note">
                {query.trim()
                  ? t("library", "noMatch")
                  : media === "image"
                    ? t("libraryPicker", allowUpload ? "emptyImage" : "emptyImageNoUpload")
                    : t("library", "libraryEmpty")}
              </p>
            )}
            {visible.length > 0 && (
              <div className="lp-grid">
                {visible.map((work) => {
                  const badge = work.sculptureUrl
                    ? t("libraryPicker", "sculpture")
                    : work.videoUrl
                      ? t("libraryPicker", "video")
                      : null;
                  const meta = [work.year, work.medium, work.dimensions].filter(Boolean).join(" · ");
                  return (
                    <button key={work.id} type="button" className="lp-card" onClick={() => pick(work)}>
                      <span className="lp-thumb">
                        {work.imageUrl ? (
                          <img src={work.imageUrl} alt={work.altText ?? ""} loading="lazy" />
                        ) : (
                          <span className="lp-thumb-empty">{badge ?? work.title}</span>
                        )}
                        {badge && work.imageUrl && <span className="lp-badge">{badge}</span>}
                      </span>
                      <span className="lp-card-title">{work.title}</span>
                      {meta && <span className="lp-card-meta">{meta}</span>}
                      {work.artist && <span className="lp-card-meta">{work.artist}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="lp-upload">
          <button type="button" className="lp-drop" onClick={() => fileRef.current?.click()}>
            {previewUrl ? (
              <img src={previewUrl} alt="" />
            ) : (
              <span>{t("libraryPicker", "chooseFile")}</span>
            )}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              chooseFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <label className="lp-field">
            <span>{t("library", "artworkTitle")} *</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("library", "artworkTitlePlaceholder")}
            />
          </label>
          <div className="lp-row">
            <label className="lp-field">
              <span>
                {t("library", "artworkYear")} ({t("libraryPicker", "optional")})
              </span>
              <input value={year} onChange={(event) => setYear(event.target.value)} placeholder="2026" />
            </label>
            <label className="lp-field">
              <span>
                {t("library", "artworkDimensions")} ({t("libraryPicker", "optional")})
              </span>
              <input
                value={dimensions}
                onChange={(event) => setDimensions(event.target.value)}
                placeholder="130 × 94 cm"
              />
            </label>
          </div>
          <label className="lp-field">
            <span>
              {t("library", "artworkMedium")} ({t("libraryPicker", "optional")})
            </span>
            <input value={medium} onChange={(event) => setMedium(event.target.value)} />
          </label>
          <p className="lp-note">{t("libraryPicker", "uploadHint")}</p>
          {uploadError && (
            <p className="lp-error" role="alert">
              {uploadError}
            </p>
          )}
          <button
            type="button"
            className="lp-submit"
            disabled={uploading}
            onClick={() => void submitUpload()}
          >
            {uploading
              ? `${t("library", "uploading")}${progress !== null ? ` ${progress}%` : ""}`
              : t("libraryPicker", "addAndUse")}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <>
      <style>{`
        .lp-trigger { border: 1px solid var(--ink, #111); background: var(--ink, #111); color: var(--paper, #fff); border-radius: 999px; padding: 8px 16px; font-size: 12px; font-weight: 600; cursor: pointer; }
        .lp-trigger:hover { opacity: .85; }
        .lp-overlay { position: fixed; inset: 0; z-index: 120; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; padding: 18px; }
        .lp-panel { width: 100%; max-width: 880px; max-height: 88dvh; display: flex; flex-direction: column; background: var(--paper, #fff); color: var(--ink, #111); border: 1px solid var(--line, rgba(0,0,0,.14)); border-radius: 14px; padding: 22px; box-shadow: 0 24px 70px rgba(0,0,0,.28); }
        .lp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
        .lp-title { margin: 0; font: 450 24px/1.15 var(--font-display), Georgia, serif; letter-spacing: -.01em; }
        .lp-subtitle { margin: 6px 0 0; color: var(--muted, rgba(0,0,0,.6)); font-size: 12px; line-height: 1.6; }
        .lp-close { flex: none; width: 32px; height: 32px; border: 1px solid var(--line, rgba(0,0,0,.14)); border-radius: 50%; background: transparent; color: var(--ink, #111); font-size: 16px; line-height: 1; cursor: pointer; }
        .lp-tabs { display: flex; gap: 8px; margin: 16px 0 0; flex-wrap: wrap; }
        .lp-tab { border: 1px solid var(--line, rgba(0,0,0,.14)); background: transparent; color: var(--ink, #111); border-radius: 999px; padding: 7px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
        .lp-tab[aria-selected="true"] { background: var(--ink, #111); color: var(--paper, #fff); border-color: var(--ink, #111); }
        .lp-search { margin: 16px 0 0; width: 100%; padding: 10px 12px; border: 1px solid var(--line, rgba(0,0,0,.14)); border-radius: 8px; background: var(--surface-2, #f5f5f5); color: var(--ink, #111); font: inherit; font-size: 13px; }
        .lp-body { margin-top: 16px; overflow-y: auto; min-height: 120px; }
        .lp-note { margin: 0; color: var(--muted, rgba(0,0,0,.6)); font-size: 12.5px; line-height: 1.7; }
        .lp-error { margin: 0; color: var(--danger, #b3261e); font-size: 12.5px; line-height: 1.7; font-weight: 600; }
        .lp-retry { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
        .lp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; }
        .lp-card { display: grid; gap: 4px; text-align: left; padding: 8px; border: 1px solid var(--line, rgba(0,0,0,.14)); border-radius: 10px; background: var(--surface-3, #fff); color: var(--ink, #111); cursor: pointer; min-width: 0; }
        .lp-card:hover { border-color: var(--ink, #111); }
        .lp-thumb { position: relative; display: block; aspect-ratio: 4 / 3; border-radius: 6px; overflow: hidden; background: var(--surface-2, #f5f5f5); }
        .lp-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .lp-thumb-empty { display: grid; place-items: center; width: 100%; height: 100%; padding: 10px; text-align: center; color: var(--muted, rgba(0,0,0,.6)); font-size: 12px; font-weight: 600; }
        .lp-badge { position: absolute; top: 6px; left: 6px; padding: 2px 8px; border-radius: 999px; background: rgba(0,0,0,.72); color: #fff; font-size: 10px; font-weight: 700; letter-spacing: .04em; }
        .lp-card-title { font-size: 12.5px; font-weight: 700; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lp-card-meta { font-size: 11px; color: var(--muted, rgba(0,0,0,.6)); line-height: 1.45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .lp-upload { margin-top: 16px; display: grid; gap: 12px; overflow-y: auto; }
        .lp-drop { min-height: 150px; border: 1px dashed var(--line, rgba(0,0,0,.3)); border-radius: 10px; background: var(--surface-2, #f5f5f5); color: var(--muted, rgba(0,0,0,.6)); font-size: 13px; font-weight: 600; cursor: pointer; display: grid; place-items: center; overflow: hidden; padding: 0; }
        .lp-drop img { width: 100%; max-height: 260px; object-fit: contain; display: block; }
        .lp-field { display: grid; gap: 6px; font-size: 12px; font-weight: 600; }
        .lp-field > span { color: var(--muted, rgba(0,0,0,.6)); font-weight: 500; }
        .lp-field input { width: 100%; padding: 10px 12px; border: 1px solid var(--line, rgba(0,0,0,.14)); border-radius: 8px; background: var(--surface-3, #fff); color: var(--ink, #111); font: inherit; font-weight: 400; }
        .lp-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        @media (max-width: 560px) { .lp-row { grid-template-columns: 1fr; } .lp-panel { padding: 16px; } }
        .lp-submit { border: 1px solid var(--ink, #111); background: var(--ink, #111); color: var(--paper, #fff); border-radius: 999px; padding: 11px 18px; font-size: 13px; font-weight: 700; cursor: pointer; }
        .lp-submit:disabled { opacity: .55; cursor: default; }
      `}</style>
      {!inline && (
        <button type="button" className="lp-trigger" onClick={() => setOpen(true)}>
          {buttonLabel ?? t("libraryPicker", "button")}
        </button>
      )}
      {open &&
        (inline ? (
          panel
        ) : (
          <div
            className="lp-overlay"
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
            {panel}
          </div>
        ))}
    </>
  );
}
