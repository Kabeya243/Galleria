"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { OPEN_CALL_FIELD_LABELS, OPEN_CALL_FIELD_TYPES, type OpenCallFieldType } from "@/lib/open-calls";

// Open Calls manager (owner): create a call, build its form, publish
// it, and read the responses. All data lives in the database (Prisma
// OpenCall / OpenCallField / OpenCallResponse); nothing in localStorage.
//
// Design v2 (30 Dec 2026, maquette 10 Open Calls): warm gallery
// white, Lakisa night blue #203E64, Lakisa gold, no green. Editorial
// cards: the first visible call is the hero card, the rest sit beside
// it with a gold rule; the deadline is set in large gold serif with a
// real countdown computed from the stored deadline, and the response
// count is set in large navy serif so applications read first.
// Creation is one small gesture: the "+ New call" pill (and the
// "Create a call" card in the grid) opens the create form. Filters
// and search only narrow the calls already loaded on this page.
// Component styles live in the <style> block at the bottom of this
// file so globals.css, the public /open-calls pages and the other
// tools stay untouched.
type FieldRow = {
  id?: string;
  label: string;
  type: OpenCallFieldType;
  required: boolean;
  options: string[];
};

type CallSummary = {
  id: string;
  title: string;
  slug: string;
  description: string;
  deadline: string | null;
  status: string;
  responseCount: number;
  fieldCount: number;
  createdAt: string;
};

type CallDetail = CallSummary & {
  fields: FieldRow[];
  responses: { id: string; answers: Record<string, unknown>; createdAt: string }[];
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  published: "Open",
  closed: "Closed",
};

type Filter = "all" | "published" | "draft" | "closed";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "published", label: "Open" },
  { value: "draft", label: "Drafts" },
  { value: "closed", label: "Closed" },
];

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "avif"];

// One work a response can contribute to an exhibition: the image file
// plus the details the form asked for next to it. The launch call
// asks per work for a file, a title, a medium and dimensions
// (launch-work1 + launch-work1-title + ...), so the matching fields
// are found by id suffix first, then by label.
type ImportCandidate = {
  fileFieldId: string;
  fileName: string;
  fileKey: string;
  selected: boolean;
  title: string;
  artist: string;
  medium: string;
  dimensions: string;
};

function textAnswer(fields: FieldRow[], answers: Record<string, unknown>, fieldId: string): string {
  const value = answers[fieldId];
  return typeof value === "string" ? value : "";
}

function buildImportCandidates(
  fields: FieldRow[],
  answers: Record<string, unknown>,
): ImportCandidate[] {
  const artistField = fields.find(
    (f) =>
      f.type !== "file" &&
      /name|artist/i.test(f.label),
  );
  const artist = artistField?.id ? textAnswer(fields, answers, artistField.id) : "";
  const candidates: ImportCandidate[] = [];
  for (const field of fields) {
    if (field.type !== "file" || !field.id) continue;
    const file = answers[field.id] as { key?: string; name?: string } | undefined;
    if (!file || typeof file !== "object" || !file.key || !file.name) continue;
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!IMAGE_EXTENSIONS.includes(extension)) continue;
    const bySuffix = (suffix: string) =>
      fields.find((f) => f.id === `${field.id}-${suffix}`)?.id;
    const byLabel = (keyword: RegExp) =>
      fields.find((f) => f.type !== "file" && keyword.test(f.label))?.id;
    const titleId = bySuffix("title") ?? byLabel(/title/i);
    const mediumId = bySuffix("medium") ?? byLabel(/medium/i);
    const dimensionsId = bySuffix("dimensions") ?? byLabel(/dimension/i);
    candidates.push({
      fileFieldId: field.id,
      fileName: file.name,
      fileKey: file.key,
      selected: true,
      title:
        (titleId ? textAnswer(fields, answers, titleId) : "") ||
        file.name.replace(/\.[^.]+$/, "") ||
        "Untitled work",
      artist,
      medium: mediumId ? textAnswer(fields, answers, mediumId) : "",
      dimensions: dimensionsId ? textAnswer(fields, answers, dimensionsId) : "",
    });
  }
  return candidates;
}

function publicUrl(slug: string): string {
  if (typeof window === "undefined") return `/open-calls/${slug}`;
  return `${window.location.origin}/open-calls/${slug}`;
}

function answerText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "N/A";
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.join(", ");
    const file = value as { name?: string };
    return file.name ?? "File";
  }
  return String(value);
}

// "31 Dec 2026" for the large gold serif deadline.
function deadlineLabel(deadline: string | null): string {
  if (!deadline) return "Date to set";
  return new Date(deadline).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// Real countdown from the stored deadline: calendar days while there
// is time, hours on the last day, and how long ago it passed.
function countdownLabel(deadline: string | null, now: number): string | null {
  if (!deadline) return null;
  const target = new Date(deadline).getTime();
  if (Number.isNaN(target)) return null;
  const diff = target - now;
  if (diff <= 0) {
    const daysAgo = Math.floor(-diff / 86_400_000);
    if (daysAgo === 0) return "Deadline passed today";
    return `Deadline passed ${daysAgo} day${daysAgo > 1 ? "s" : ""} ago`;
  }
  if (diff < 86_400_000) {
    const hours = Math.max(1, Math.ceil(diff / 3_600_000));
    return hours === 1 ? "1 hour left" : `${hours} hours left`;
  }
  const startOf = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((startOf(target) - startOf(now)) / 86_400_000);
  if (days <= 1) return "Closes tomorrow";
  return `${days} days left`;
}

export default function OpenCallsTool() {
  const [calls, setCalls] = useState<CallSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  // Ticks once a minute so the countdowns stay true while the page
  // sits open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // Add-to-exhibition import (per response).
  const [exhibitions, setExhibitions] = useState<{ id: string; title: string }[]>([]);
  const [exhibitionsLoaded, setExhibitionsLoaded] = useState(false);
  const [importResponseId, setImportResponseId] = useState<string | null>(null);
  const [importExhibitionId, setImportExhibitionId] = useState("");
  const [importWorks, setImportWorks] = useState<ImportCandidate[]>([]);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    count: number;
    exhibitionId: string;
    exhibitionTitle: string;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const loadExhibitions = useCallback(async () => {
    if (exhibitionsLoaded) return;
    try {
      const res = await fetch("/api/exhibitions");
      if (!res.ok) throw new Error("Could not load your exhibitions.");
      const json = (await res.json()) as { exhibitions?: { id: string; title: string }[] };
      const list = (json.exhibitions ?? []).map((e) => ({ id: e.id, title: e.title }));
      setExhibitions(list);
      setExhibitionsLoaded(true);
      if (list.length > 0) setImportExhibitionId((current) => current || list[0].id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not load your exhibitions.");
    }
  }, [exhibitionsLoaded]);

  const openImport = useCallback(
    (response: { id: string; answers: Record<string, unknown> }) => {
      if (!detail) return;
      setImportResponseId(response.id);
      setImportWorks(buildImportCandidates(detail.fields, response.answers));
      setImportResult(null);
      setImportError(null);
      void loadExhibitions();
    },
    [detail, loadExhibitions],
  );

  const runImport = useCallback(async () => {
    if (!detail || !importResponseId || !importExhibitionId) return;
    const selected = importWorks.filter((w) => w.selected);
    if (selected.length === 0) {
      setImportError("Select at least one work to add.");
      return;
    }
    setImporting(true);
    setImportError(null);
    setImportResult(null);
    try {
      const res = await fetch(
        `/api/open-calls/${encodeURIComponent(detail.id)}/responses/${encodeURIComponent(importResponseId)}/import`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            exhibitionId: importExhibitionId,
            works: selected.map((w) => ({
              fileFieldId: w.fileFieldId,
              title: w.title,
              artist: w.artist,
              medium: w.medium,
              dimensions: w.dimensions,
            })),
          }),
        },
      );
      const json = (await res.json()) as {
        artworks?: { id: string; title: string }[];
        exhibitionTitle?: string;
        error?: string;
        failed?: { error: string }[];
      };
      if (!res.ok) throw new Error(json.error ?? "Could not add those works.");
      const exhibition = exhibitions.find((e) => e.id === importExhibitionId);
      setImportResult({
        count: json.artworks?.length ?? 0,
        exhibitionId: importExhibitionId,
        exhibitionTitle: json.exhibitionTitle ?? exhibition?.title ?? "the exhibition",
      });
      if (json.failed && json.failed.length > 0) {
        setImportError(
          `${json.failed.length} work${json.failed.length > 1 ? "s" : ""} could not be added: ${json.failed[0].error}`,
        );
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not add those works.");
    } finally {
      setImporting(false);
    }
  }, [detail, importResponseId, importExhibitionId, importWorks, exhibitions]);

  // Create form.
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [deadline, setDeadline] = useState("");

  // Builder state (edited locally, saved with Save).
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editDeadline, setEditDeadline] = useState("");
  const [fields, setFields] = useState<FieldRow[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [newType, setNewType] = useState<OpenCallFieldType>("short_text");
  const [newRequired, setNewRequired] = useState(false);
  const [newOptions, setNewOptions] = useState("");

  const loadCalls = useCallback(async () => {
    try {
      const res = await fetch("/api/open-calls");
      if (!res.ok) throw new Error("Could not load your open calls.");
      const json = (await res.json()) as { openCalls?: CallSummary[] };
      setCalls(json.openCalls ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load your open calls.");
    } finally {
      setLoaded(true);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/open-calls/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error("Could not load this open call.");
      const json = (await res.json()) as { openCall?: CallDetail };
      const call = json.openCall;
      if (!call) throw new Error("Could not load this open call.");
      setDetail(call);
      setEditTitle(call.title);
      setEditDescription(call.description);
      setEditDeadline(call.deadline ? call.deadline.slice(0, 16) : "");
      setFields(call.fields);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this open call.");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCalls();
  }, [loadCalls]);

  async function createCall(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!title.trim()) {
      setError("Give the open call a title.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/open-calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          deadline: deadline || null,
          fields: [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not create the open call.");
        return;
      }
      setTitle("");
      setDescription("");
      setDeadline("");
      setShowCreate(false);
      setNotice(`"${data.openCall.title}" created. Build its form below, then publish it.`);
      await loadCalls();
      setSelectedId(data.openCall.id as string);
      await loadDetail(data.openCall.id as string);
    } catch {
      setError("Could not create the open call. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function saveDetail() {
    if (!detail) return;
    setError(null);
    setNotice(null);
    if (!editTitle.trim()) {
      setError("Give the open call a title.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/open-calls/${encodeURIComponent(detail.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDescription.trim(),
          deadline: editDeadline || null,
          fields: fields.map((f) => ({
            label: f.label,
            type: f.type,
            required: f.required,
            options: f.options,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not save the open call.");
        return;
      }
      setNotice("Saved.");
      await loadCalls();
      await loadDetail(detail.id);
    } catch {
      setError("Could not save the open call. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(status: "draft" | "published" | "closed") {
    if (!detail) return;
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/open-calls/${encodeURIComponent(detail.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not change the status.");
        return;
      }
      setNotice(
        status === "published"
          ? `Published. Share the public link: ${publicUrl(detail.slug)}`
          : status === "closed"
            ? "Closed. The public form no longer accepts responses."
            : "Back to draft. The public link no longer works.",
      );
      await loadCalls();
      await loadDetail(detail.id);
    } catch {
      setError("Could not change the status. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteCall(id: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/open-calls/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete the open call.");
      setNotice("Open call deleted.");
      setConfirmingDeleteId(null);
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await loadCalls();
    } catch {
      setError("Could not delete the open call. Try again.");
    }
  }

  function addField() {
    if (!newLabel.trim()) {
      setError("Give the field a label.");
      return;
    }
    const needsOptions = newType === "select" || newType === "checkbox";
    const options = newOptions
      .split("\n")
      .map((o) => o.trim())
      .filter(Boolean);
    if (needsOptions && options.length === 0) {
      setError("A dropdown or checkbox field needs at least one choice (one per line).");
      return;
    }
    setError(null);
    setFields((current) => [
      ...current,
      { label: newLabel.trim(), type: newType, required: newRequired, options },
    ]);
    setNewLabel("");
    setNewOptions("");
    setNewRequired(false);
  }

  function moveField(index: number, direction: -1 | 1) {
    setFields((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function copyLink(slug: string) {
    try {
      await navigator.clipboard.writeText(publicUrl(slug));
      setCopied(slug);
      window.setTimeout(() => setCopied((c) => (c === slug ? null : c)), 2500);
    } catch {
      setError("Could not copy the link. Copy it from the address bar of the public page.");
    }
  }

  const selected = detail ?? calls.find((c) => c.id === selectedId) ?? null;

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return calls.filter(
      (call) =>
        (filter === "all" || call.status === filter) &&
        (needle === "" ||
          call.title.toLowerCase().includes(needle) ||
          call.description.toLowerCase().includes(needle)),
    );
  }, [calls, filter, query]);
  const hero = visible[0] ?? null;
  const rest = visible.slice(1);
  const openCount = calls.filter((c) => c.status === "published").length;
  const totalResponses = calls.reduce((sum, c) => sum + c.responseCount, 0);

  function openCall(id: string, toResponses = false) {
    setSelectedId(id);
    void loadDetail(id).then(() => {
      if (toResponses) {
        window.setTimeout(() => {
          document
            .getElementById("oc-responses")
            ?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 60);
      }
    });
  }

  function statusChip(call: CallSummary) {
    return (
      <span className={`oc-status oc-status-${call.status}`}>
        <span className="oc-status-dot" aria-hidden="true" />
        {STATUS_LABEL[call.status] ?? call.status}
      </span>
    );
  }

  function cardActions(call: CallSummary) {
    return (
      <span className="oc-card-links">
        {call.status === "published" ? (
          <button
            type="button"
            className="oc-textbtn"
            onClick={() => void copyLink(call.slug)}
            title={publicUrl(call.slug)}
          >
            {copied === call.slug ? "Link copied" : "Copy public link"}
          </button>
        ) : (
          <span className="oc-card-note">Not published yet</span>
        )}
        {confirmingDeleteId === call.id ? (
          <>
            <button type="button" className="oc-textbtn oc-textbtn-danger" onClick={() => void deleteCall(call.id)}>
              Confirm delete
            </button>
            <button type="button" className="oc-textbtn" onClick={() => setConfirmingDeleteId(null)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="oc-textbtn" onClick={() => setConfirmingDeleteId(call.id)}>
            Delete
          </button>
        )}
      </span>
    );
  }

  function deadlineBlock(call: CallSummary, large: boolean) {
    const countdown = countdownLabel(call.deadline, now);
    return (
      <div className="oc-deadline">
        <span className="oc-kicker">Deadline</span>
        <span className={`oc-deadline-date${large ? " oc-deadline-date-lg" : ""}${call.deadline ? "" : " oc-deadline-unset"}`}>
          {deadlineLabel(call.deadline)}
        </span>
        {countdown && <span className="oc-countdown">{countdown}</span>}
      </div>
    );
  }

  return (
    <div className="oc-wrap">
      <div className="oc-toprow">
        <p className="oc-eyebrow">Open calls · Applications</p>
        <p className="oc-topcount">
          {calls.length} call{calls.length === 1 ? "" : "s"} · {openCount} open ·{" "}
          {totalResponses} application{totalResponses === 1 ? "" : "s"} received
        </p>
        <button
          type="button"
          className="oc-newbtn"
          onClick={() => setShowCreate((v) => !v)}
          aria-expanded={showCreate}
        >
          <Plus size={15} strokeWidth={2.4} aria-hidden="true" /> New call
        </button>
      </div>

      <div className="oc-controls">
        <div className="oc-filters" role="group" aria-label="Filter open calls by status">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              className={`oc-chip${filter === f.value ? " oc-chip-on" : ""}`}
              onClick={() => setFilter(f.value)}
              aria-pressed={filter === f.value}
            >
              {f.label}
            </button>
          ))}
        </div>
        <label className="oc-search">
          <Search size={16} aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search a call…"
            aria-label="Search your open calls"
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="oc-alert">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="oc-notice">
          {notice}
        </p>
      )}

      {(showCreate || (loaded && calls.length === 0)) && (
        <form onSubmit={createCall} className="oc-create">
          <div>
            <h2 className="oc-create-title">Create a call</h2>
            <p className="oc-create-sub">A title, a deadline, and it is ready to build.</p>
          </div>
          <label className="oc-field">
            <span>Title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Residency 2027: open call for painters" maxLength={160} />
          </label>
          <label className="oc-field">
            <span>Description</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this call for, who can apply, what happens next…" rows={3} />
          </label>
          <div className="oc-create-row">
            <label className="oc-field oc-field-deadline">
              <span>Deadline (optional)</span>
              <input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </label>
            <div className="oc-create-actions">
              {calls.length > 0 && (
                <button type="button" className="oc-btn oc-btn-ghost" onClick={() => setShowCreate(false)}>
                  Cancel
                </button>
              )}
              <button type="submit" className="oc-btn oc-btn-navy" disabled={saving}>
                {saving ? "Creating…" : "Create open call"}
              </button>
            </div>
          </div>
        </form>
      )}

      {!loaded ? (
        <div className="oc-empty">
          <strong>Loading your open calls…</strong>
        </div>
      ) : loadError ? (
        <div className="oc-empty">
          <strong>Could not load your open calls.</strong>
          <p>{loadError}</p>
        </div>
      ) : calls.length === 0 ? null : visible.length === 0 ? (
        <div className="oc-empty">
          <strong>No call matches.</strong>
          <p>Try another filter, or clear the search.</p>
        </div>
      ) : (
        <div className="oc-grid">
          {hero && (
            <article className={`oc-card oc-hero${selectedId === hero.id ? " oc-card-selected" : ""}`}>
              <div className="oc-card-head">
                <span className="oc-kicker">
                  Open call · {hero.fieldCount} field{hero.fieldCount === 1 ? "" : "s"}
                </span>
                {statusChip(hero)}
              </div>
              <h2 className="oc-hero-title">{hero.title}</h2>
              {hero.description && <p className="oc-hero-desc">{hero.description}</p>}
              <p className="oc-hero-meta">
                Created{" "}
                {new Date(hero.createdAt).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
                {hero.status === "published" && (
                  <>
                    {" · "}
                    <a href={publicUrl(hero.slug)} target="_blank" rel="noreferrer">
                      /open-calls/{hero.slug}
                    </a>
                  </>
                )}
              </p>
              <div className="oc-hero-foot">
                {deadlineBlock(hero, true)}
                <div className="oc-responses-count">
                  <span className="oc-responses-num">{hero.responseCount}</span>
                  <span className="oc-responses-label">
                    application{hero.responseCount === 1 ? "" : "s"} received
                  </span>
                </div>
              </div>
              <div className="oc-card-actions">
                <button type="button" className="oc-btn oc-btn-navy" onClick={() => openCall(hero.id, true)}>
                  View applications
                </button>
                <button type="button" className="oc-btn oc-btn-ghost" onClick={() => openCall(hero.id)}>
                  Open
                </button>
                {cardActions(hero)}
              </div>
            </article>
          )}

          {rest.map((call) => (
            <article key={call.id} className={`oc-card${selectedId === call.id ? " oc-card-selected" : ""}`}>
              <div className="oc-card-head">
                <span className="oc-kicker">
                  Open call · {call.fieldCount} field{call.fieldCount === 1 ? "" : "s"}
                </span>
                {statusChip(call)}
              </div>
              <h3 className="oc-card-title">{call.title}</h3>
              {call.description && <p className="oc-card-desc">{call.description}</p>}
              <div className="oc-card-foot">
                {deadlineBlock(call, false)}
                <p className="oc-card-responses">
                  <strong>{call.responseCount}</strong> application
                  {call.responseCount === 1 ? "" : "s"} received
                </p>
              </div>
              <div className="oc-card-actions">
                <button type="button" className="oc-btn oc-btn-ghost" onClick={() => openCall(call.id)}>
                  Open
                </button>
                {call.responseCount > 0 && (
                  <button type="button" className="oc-btn oc-btn-navy" onClick={() => openCall(call.id, true)}>
                    View applications
                  </button>
                )}
                {cardActions(call)}
              </div>
            </article>
          ))}

          <button type="button" className="oc-create-card" onClick={() => setShowCreate(true)}>
            <span className="oc-create-plus" aria-hidden="true">
              <Plus size={20} strokeWidth={2} />
            </span>
            <span>
              <span className="oc-create-card-title">Create a call</span>
              <span className="oc-create-card-sub">A title, a deadline, and it is live.</span>
            </span>
          </button>
        </div>
      )}

      {selectedId && detailLoading && (
        <div className="oc-empty">
          <strong>Loading the open call…</strong>
        </div>
      )}

      {detail && selected && (
        <section className="oc-detail">
          <div className="oc-card-head">
            <span className="oc-kicker">Open call</span>
            {statusChip(selected)}
          </div>
          <h2 className="oc-detail-title">{selected.title}</h2>
          <div className="oc-detail-meta">
            {deadlineBlock(selected, false)}
            <div className="oc-responses-count">
              <span className="oc-responses-num">{detail.responses.length}</span>
              <span className="oc-responses-label">
                application{detail.responses.length === 1 ? "" : "s"} received
              </span>
            </div>
            {selected.status === "published" && (
              <p className="oc-public-link">
                Public link{" "}
                <a href={publicUrl(selected.slug)} target="_blank" rel="noreferrer">
                  {publicUrl(selected.slug)}
                </a>
              </p>
            )}
          </div>

          <div className="oc-status-actions">
            {selected.status !== "published" && (
              <button type="button" className="oc-btn oc-btn-navy" onClick={() => void setStatus("published")} disabled={saving || fields.length === 0}>
                Publish
              </button>
            )}
            {selected.status === "published" && (
              <button type="button" className="oc-btn oc-btn-navy" onClick={() => void setStatus("closed")} disabled={saving}>
                Close the call
              </button>
            )}
            {selected.status === "closed" && (
              <button type="button" className="oc-btn oc-btn-navy" onClick={() => void setStatus("published")} disabled={saving}>
                Reopen
              </button>
            )}
            {selected.status === "published" && (
              <button type="button" className="oc-btn oc-btn-ghost" onClick={() => void setStatus("draft")} disabled={saving}>
                Back to draft
              </button>
            )}
            <span className="oc-card-note">
              {fields.length === 0
                ? "Add at least one field below before publishing."
                : "Publishing makes the public link live."}
            </span>
          </div>

          <h3 className="oc-section-title">Details</h3>
          <div className="oc-form-grid">
            <label className="oc-field">
              <span>Title</span>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} maxLength={160} />
            </label>
            <label className="oc-field">
              <span>Description</span>
              <textarea value={editDescription} onChange={(e) => setEditDescription(e.target.value)} rows={3} />
            </label>
            <label className="oc-field oc-field-deadline">
              <span>Deadline (optional)</span>
              <input type="datetime-local" value={editDeadline} onChange={(e) => setEditDeadline(e.target.value)} />
            </label>
          </div>

          <h3 className="oc-section-title">Form fields ({fields.length})</h3>
          {fields.length === 0 ? (
            <div className="oc-empty oc-empty-inline">
              <strong>No fields yet.</strong>
              <p>Add the questions applicants must answer: a name, an email, a portfolio link, a file…</p>
            </div>
          ) : (
            <ul className="oc-fields-list">
              {fields.map((field, index) => (
                <li key={field.id ?? `new-${index}`} className="oc-field-row">
                  <strong>{field.label}</strong>
                  <span className="oc-field-meta">
                    {OPEN_CALL_FIELD_LABELS[field.type]}
                    {field.required ? " · Required" : " · Optional"}
                    {field.options.length > 0 ? ` · ${field.options.join(", ")}` : ""}
                  </span>
                  <span className="oc-field-tools">
                    <button type="button" className="oc-textbtn" onClick={() => moveField(index, -1)} disabled={index === 0} aria-label="Move up">
                      ↑
                    </button>
                    <button type="button" className="oc-textbtn" onClick={() => moveField(index, 1)} disabled={index === fields.length - 1} aria-label="Move down">
                      ↓
                    </button>
                    <button type="button" className="oc-textbtn" onClick={() => setFields((c) => c.filter((_, i) => i !== index))}>
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="oc-add-field">
            <label className="oc-field oc-add-field-label">
              <span>New field label</span>
              <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="e.g. Portfolio link" maxLength={120} />
            </label>
            <label className="oc-field">
              <span>Type</span>
              <select value={newType} onChange={(e) => setNewType(e.target.value as OpenCallFieldType)}>
                {OPEN_CALL_FIELD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {OPEN_CALL_FIELD_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>
            <label className="oc-required">
              <input type="checkbox" checked={newRequired} onChange={(e) => setNewRequired(e.target.checked)} />
              Required
            </label>
            <button type="button" className="oc-btn oc-btn-navy" onClick={addField}>
              Add field
            </button>
          </div>
          {(newType === "select" || newType === "checkbox") && (
            <label className="oc-field oc-options">
              <span>Choices (one per line)</span>
              <textarea value={newOptions} onChange={(e) => setNewOptions(e.target.value)} rows={3} placeholder={"Painting\nSculpture\nPhotography"} />
            </label>
          )}
          <div className="oc-save-row">
            <button type="button" className="oc-btn oc-btn-navy" onClick={() => void saveDetail()} disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>

          <div className="oc-responses-head" id="oc-responses">
            <h3 className="oc-section-title oc-section-title-flush">
              Applications ({detail.responses.length})
            </h3>
            {detail.responses.length > 0 && (
              <a
                className="oc-btn oc-btn-navy oc-btn-link"
                href={`/api/open-calls/${encodeURIComponent(detail.id)}/export`}
              >
                Download applications (CSV)
              </a>
            )}
          </div>
          <p className="oc-responses-note">
            The CSV holds every response with its files as download links. To hang a
            submitted work in one of your exhibitions, use “Add to exhibition” on its
            row: the file is copied into your library and added to the exhibition you
            choose.
          </p>
          {detail.responses.length === 0 ? (
            <div className="oc-empty oc-empty-inline">
              <strong>No applications yet.</strong>
              <p>Once the call is published and shared, applications appear here.</p>
            </div>
          ) : (
            <div className="oc-table-scroll">
              <table className="oc-table">
                <thead>
                  <tr>
                    <th>Received</th>
                    {detail.fields.map((field) => (
                      <th key={field.id ?? field.label}>{field.label}</th>
                    ))}
                    <th>Use it</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.responses.map((response) => (
                    <tr key={response.id}>
                      <td>{new Date(response.createdAt).toLocaleString("en-GB")}</td>
                      {detail.fields.map((field) => {
                        const value = field.id ? response.answers[field.id] : undefined;
                        const file = value as { key?: string; name?: string } | undefined;
                        return (
                          <td key={field.id ?? field.label}>
                            {field.type === "file" && file && typeof file === "object" && file.key ? (
                              <a href={`/api/open-calls/files/${file.key}`} target="_blank" rel="noreferrer">
                                {file.name ?? "File"}
                              </a>
                            ) : (
                              answerText(value)
                            )}
                          </td>
                        );
                      })}
                      <td>
                        <button
                          type="button"
                          className="oc-btn oc-btn-ghost oc-btn-small"
                          onClick={() => openImport(response)}
                        >
                          Add to exhibition
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {importResponseId && detail && (
            <div className="oc-import">
              <h4 className="oc-import-title">Add to exhibition</h4>
              <p className="oc-responses-note">
                Response received{" "}
                {new Date(
                  detail.responses.find((r) => r.id === importResponseId)?.createdAt ?? "",
                ).toLocaleString("en-GB")}
                . Each image below becomes a work in the exhibition you choose, and
                joins your library (“Mes œuvres”). The submission itself stays
                untouched.
              </p>
              {exhibitions.length === 0 ? (
                <p className="oc-import-text">
                  You have no exhibition yet.{" "}
                  <a href="/dashboard">Create one in your dashboard first</a>, then come back
                  here.
                </p>
              ) : (
                <>
                  <label className="oc-field oc-import-select">
                    <span>Exhibition</span>
                    <select
                      value={importExhibitionId}
                      onChange={(e) => setImportExhibitionId(e.target.value)}
                    >
                      {exhibitions.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  {importWorks.length === 0 ? (
                    <p className="oc-import-text">
                      This response has no image file to hang (only PDFs or no files).
                      Download its files from the table above instead.
                    </p>
                  ) : (
                    <div className="oc-import-works">
                      {importWorks.map((work, index) => (
                        <div key={work.fileFieldId} className="oc-import-work">
                          <label className="oc-import-file">
                            <input
                              type="checkbox"
                              checked={work.selected}
                              onChange={(e) =>
                                setImportWorks((current) =>
                                  current.map((w, i) =>
                                    i === index ? { ...w, selected: e.target.checked } : w,
                                  ),
                                )
                              }
                            />
                            <a
                              href={`/api/open-calls/files/${work.fileKey}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {work.fileName}
                            </a>
                          </label>
                          <div className="oc-import-grid">
                            <label className="oc-field">
                              <span>Title</span>
                              <input
                                value={work.title}
                                onChange={(e) =>
                                  setImportWorks((current) =>
                                    current.map((w, i) =>
                                      i === index ? { ...w, title: e.target.value } : w,
                                    ),
                                  )
                                }
                                maxLength={200}
                              />
                            </label>
                            <label className="oc-field">
                              <span>Artist</span>
                              <input
                                value={work.artist}
                                onChange={(e) =>
                                  setImportWorks((current) =>
                                    current.map((w, i) =>
                                      i === index ? { ...w, artist: e.target.value } : w,
                                    ),
                                  )
                                }
                                maxLength={200}
                              />
                            </label>
                            <label className="oc-field">
                              <span>Medium</span>
                              <input
                                value={work.medium}
                                onChange={(e) =>
                                  setImportWorks((current) =>
                                    current.map((w, i) =>
                                      i === index ? { ...w, medium: e.target.value } : w,
                                    ),
                                  )
                                }
                                maxLength={200}
                              />
                            </label>
                            <label className="oc-field">
                              <span>Dimensions</span>
                              <input
                                value={work.dimensions}
                                onChange={(e) =>
                                  setImportWorks((current) =>
                                    current.map((w, i) =>
                                      i === index ? { ...w, dimensions: e.target.value } : w,
                                    ),
                                  )
                                }
                                maxLength={100}
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="oc-import-actions">
                    <button
                      type="button"
                      className="oc-btn oc-btn-navy"
                      onClick={() => void runImport()}
                      disabled={
                        importing || importWorks.filter((w) => w.selected).length === 0
                      }
                    >
                      {importing
                        ? "Adding…"
                        : `Add ${importWorks.filter((w) => w.selected).length} work${
                            importWorks.filter((w) => w.selected).length > 1 ? "s" : ""
                          } to exhibition`}
                    </button>
                    <button
                      type="button"
                      className="oc-btn oc-btn-ghost"
                      onClick={() => {
                        setImportResponseId(null);
                        setImportResult(null);
                        setImportError(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}
              {importError && <p className="oc-alert oc-alert-inline">{importError}</p>}
              {importResult && (
                <p className="oc-notice oc-notice-inline">
                  Added {importResult.count} work{importResult.count > 1 ? "s" : ""} to “
                  {importResult.exhibitionTitle}”.{" "}
                  <a href={`/editor/${importResult.exhibitionId}`}>Open the exhibition</a> to
                  arrange them on the wall.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      <button type="button" className="oc-fab" onClick={() => setShowCreate(true)}>
        <Plus size={15} strokeWidth={2.4} aria-hidden="true" /> New call
      </button>

      <style>{`
        .oc-wrap {
          --navy: #203e64; --gold: #b08d4f; --gold-soft: #d2af69;
          --ink: #1d2733; --muted: #6f7680; --line: #e8e0d2;
          --cream: #f3ead9; --danger: #9a2b2b;
          display: grid; gap: 20px; color: var(--ink);
          background: #faf7f1; border: 1px solid var(--line); border-radius: 28px;
          padding: 26px; box-shadow: 0 24px 60px rgba(32,62,100,.08);
          font-size: 14px;
        }
        .oc-wrap > * { min-width: 0; }
        .oc-toprow { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
        .oc-eyebrow { margin: 0; color: var(--gold); font-size: 12px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; }
        .oc-topcount { margin: 0 0 0 auto; color: var(--muted); font-size: 13px; }
        .oc-newbtn, .oc-fab {
          display: inline-flex; align-items: center; gap: 6px;
          background: var(--navy); color: #fff; border: 0; border-radius: 999px;
          padding: 9px 18px; font: inherit; font-size: 13.5px; font-weight: 700; cursor: pointer;
          box-shadow: 0 10px 24px rgba(32,62,100,.22);
        }
        .oc-newbtn:hover, .oc-fab:hover { background: #2a4d7a; }
        .oc-fab { display: none; }

        .oc-controls { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
        .oc-filters { display: flex; gap: 8px; flex-wrap: wrap; }
        .oc-chip {
          border: 1px solid var(--line); background: #fff; color: var(--muted);
          border-radius: 999px; padding: 7px 16px; font: inherit; font-size: 13px;
          font-weight: 600; cursor: pointer;
        }
        .oc-chip:hover { color: var(--navy); border-color: var(--gold-soft); }
        .oc-chip-on { background: var(--navy); border-color: var(--navy); color: #fff; }
        .oc-chip-on:hover { color: #fff; }
        .oc-search {
          display: flex; align-items: center; gap: 8px; flex: 1 1 220px; max-width: 360px;
          margin-left: auto; background: #f1ece1; border: 1px solid transparent;
          border-radius: 999px; padding: 8px 16px; color: var(--muted);
        }
        .oc-search:focus-within { border-color: var(--gold-soft); background: #fff; }
        .oc-search input { border: 0; outline: 0; background: transparent; width: 100%; font: inherit; font-size: 13.5px; color: var(--ink); }

        .oc-alert { margin: 0; padding: 12px 16px; border-radius: 14px; background: #f9ecec; color: var(--danger); font-size: 13.5px; }
        .oc-notice { margin: 0; padding: 12px 16px; border-radius: 14px; background: var(--cream); color: var(--navy); font-size: 13.5px; overflow-wrap: anywhere; }
        .oc-alert-inline, .oc-notice-inline { margin-top: 12px; }

        .oc-create, .oc-detail {
          background: #fff; border: 1px solid var(--line); border-radius: 22px;
          padding: 24px; display: grid; gap: 14px;
          box-shadow: 0 18px 44px rgba(32,62,100,.07);
        }
        .oc-create { border-color: var(--gold-soft); background: linear-gradient(180deg, #fffdf8, #fbf5e9); }
        .oc-create-title { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 28px; color: var(--navy); }
        .oc-create-sub { margin: 4px 0 0; color: var(--muted); font-size: 13.5px; }
        .oc-create-row { display: flex; gap: 14px; align-items: end; flex-wrap: wrap; }
        .oc-create-actions { margin-left: auto; display: flex; gap: 10px; flex-wrap: wrap; }

        .oc-field { display: grid; gap: 6px; margin: 0; }
        .oc-field > span { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
        .oc-field input, .oc-field textarea, .oc-field select {
          font: inherit; font-size: 14px; color: var(--ink); background: #fff;
          border: 1px solid var(--line); border-radius: 12px; padding: 10px 14px; width: 100%;
          box-sizing: border-box;
        }
        .oc-field input:focus, .oc-field textarea:focus, .oc-field select:focus {
          outline: 0; border-color: var(--gold-soft); box-shadow: 0 0 0 3px rgba(210,175,105,.22);
        }
        .oc-field-deadline { max-width: 280px; }

        .oc-btn {
          display: inline-flex; align-items: center; justify-content: center; gap: 6px;
          border-radius: 999px; padding: 10px 20px; font: inherit; font-size: 13.5px;
          font-weight: 700; cursor: pointer; border: 1px solid transparent;
        }
        .oc-btn-navy { background: var(--navy); color: #fff; }
        .oc-btn-navy:hover { background: #2a4d7a; }
        .oc-btn-ghost { background: #fff; color: var(--navy); border-color: var(--line); }
        .oc-btn-ghost:hover { border-color: var(--gold-soft); }
        .oc-btn-small { padding: 7px 14px; font-size: 12.5px; white-space: nowrap; }
        .oc-btn-link { text-decoration: none; }
        .oc-btn:disabled { opacity: .55; cursor: not-allowed; }
        .oc-textbtn {
          background: none; border: 0; padding: 4px 2px; font: inherit; font-size: 13px;
          font-weight: 600; color: var(--navy); cursor: pointer;
        }
        .oc-textbtn:hover { color: var(--gold); }
        .oc-textbtn:disabled { opacity: .4; cursor: not-allowed; }
        .oc-textbtn-danger { color: var(--danger); }

        .oc-grid { display: grid; grid-template-columns: 1.12fr 1fr; gap: 18px; align-items: stretch; }
        .oc-card {
          position: relative; background: #fff; border: 1px solid var(--line);
          border-radius: 22px; padding: 24px; display: flex; flex-direction: column; gap: 12px;
          box-shadow: 0 18px 44px rgba(32,62,100,.06);
        }
        .oc-card::before {
          content: ""; position: absolute; left: 0; top: 22px; bottom: 22px; width: 4px;
          border-radius: 0 4px 4px 0; background: var(--gold-soft);
        }
        .oc-hero { grid-row: span 2; padding: 30px; background: linear-gradient(170deg, #ffffff 55%, #fbf5e9); }
        .oc-card-selected { border-color: var(--gold-soft); box-shadow: 0 22px 50px rgba(32,62,100,.12); }
        .oc-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
        .oc-kicker { color: var(--gold); font-size: 11.5px; font-weight: 800; letter-spacing: .2em; text-transform: uppercase; }
        .oc-status {
          display: inline-flex; align-items: center; gap: 7px; background: var(--cream);
          color: var(--navy); border-radius: 999px; padding: 5px 13px;
          font-size: 12.5px; font-weight: 700;
        }
        .oc-status-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--gold); }
        .oc-status-draft { color: var(--muted); }
        .oc-status-draft .oc-status-dot { background: #b9bdc4; }
        .oc-status-closed { color: var(--muted); }
        .oc-status-closed .oc-status-dot { background: var(--navy); }

        .oc-hero-title, .oc-detail-title {
          margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: clamp(30px, 3.4vw, 42px); line-height: 1.12; color: var(--ink);
          overflow-wrap: anywhere;
        }
        .oc-hero-desc { margin: 0; color: var(--muted); font-size: 15px; line-height: 1.55; max-width: 52ch; }
        .oc-hero-meta { margin: 0; color: var(--muted); font-size: 13px; }
        .oc-hero-meta a { color: var(--navy); font-weight: 600; }
        .oc-card-title {
          margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 26px; line-height: 1.18; color: var(--ink); overflow-wrap: anywhere;
        }
        .oc-card-desc {
          margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.5;
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        }

        .oc-hero-foot {
          margin-top: auto; border-top: 1px solid var(--line); padding-top: 18px;
          display: flex; align-items: flex-end; justify-content: space-between; gap: 18px; flex-wrap: wrap;
        }
        .oc-card-foot { margin-top: auto; display: flex; align-items: flex-end; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
        .oc-deadline { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
        .oc-deadline .oc-kicker { flex-basis: 100%; }
        .oc-deadline-date {
          font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 30px; line-height: 1.1; color: var(--gold);
        }
        .oc-deadline-date-lg { font-size: clamp(34px, 3.6vw, 46px); }
        .oc-deadline-unset { color: #9aa0a8; }
        .oc-countdown {
          border: 1px solid var(--line); background: #fff; color: var(--muted);
          border-radius: 999px; padding: 5px 13px; font-size: 12.5px; font-weight: 600; white-space: nowrap;
        }
        .oc-responses-count { display: flex; align-items: baseline; gap: 10px; }
        .oc-responses-num {
          font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 44px; line-height: 1; color: var(--navy);
        }
        .oc-responses-label { color: var(--muted); font-size: 13.5px; }
        .oc-card-responses { margin: 0; color: var(--navy); font-size: 13.5px; font-weight: 600; }
        .oc-card-responses strong {
          font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 24px; margin-right: 2px;
        }

        .oc-card-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
        .oc-card-links { margin-left: auto; display: inline-flex; align-items: center; gap: 12px; flex-wrap: wrap; }
        .oc-card-note { color: var(--muted); font-size: 13px; }

        .oc-create-card {
          display: flex; align-items: center; gap: 18px; text-align: left; cursor: pointer;
          background: var(--cream); border: 1px solid var(--gold-soft); border-radius: 22px;
          padding: 24px; font: inherit; color: var(--ink); width: 100%;
        }
        .oc-create-card:hover { background: #f7eeda; }
        .oc-create-plus {
          flex: 0 0 auto; width: 52px; height: 52px; border-radius: 50%;
          display: grid; place-items: center; background: #fff; color: var(--gold);
          box-shadow: 0 8px 20px rgba(32,62,100,.10);
        }
        .oc-create-card-title {
          display: block; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 26px; color: var(--navy);
        }
        .oc-create-card-sub { display: block; margin-top: 3px; color: var(--muted); font-size: 13.5px; }

        .oc-empty {
          border: 1px dashed var(--gold-soft); border-radius: 22px; background: #fffdf8;
          padding: 28px; text-align: center; color: var(--muted);
        }
        .oc-empty strong {
          display: block; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 22px; color: var(--navy); margin-bottom: 6px;
        }
        .oc-empty p { margin: 0; font-size: 13.5px; }
        .oc-empty-inline { padding: 20px; }

        .oc-detail { gap: 16px; }
        .oc-detail-meta { display: flex; align-items: flex-end; gap: 28px; flex-wrap: wrap; }
        .oc-public-link { margin: 0; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
        .oc-public-link a, .oc-table a, .oc-import a { color: var(--navy); font-weight: 600; }
        .oc-status-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
        .oc-section-title {
          margin: 10px 0 0; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 22px; color: var(--navy);
        }
        .oc-section-title-flush { margin: 0; }
        .oc-form-grid { display: grid; gap: 14px; }

        .oc-fields-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
        .oc-field-row {
          display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
          border: 1px solid var(--line); border-radius: 14px; padding: 12px 16px; background: #fffdf8;
        }
        .oc-field-row strong { font-size: 14px; }
        .oc-field-meta { color: var(--muted); font-size: 13px; }
        .oc-field-tools { margin-left: auto; display: inline-flex; gap: 10px; }
        .oc-add-field { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; }
        .oc-add-field-label { flex: 1 1 220px; }
        .oc-required { display: flex; gap: 7px; align-items: center; font-size: 13.5px; padding-bottom: 12px; }
        .oc-options { margin-top: 2px; }
        .oc-save-row { display: flex; }

        .oc-responses-head {
          display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
          border-top: 1px solid var(--line); padding-top: 20px; margin-top: 6px;
          scroll-margin-top: 20px;
        }
        .oc-responses-head .oc-btn { margin-left: auto; }
        .oc-responses-note { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.55; }
        .oc-table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 16px; }
        .oc-table { width: 100%; border-collapse: collapse; font-size: 13.5px; background: #fff; }
        .oc-table th {
          text-align: left; padding: 12px 14px; background: #fbf5e9; color: var(--navy);
          font-size: 11.5px; letter-spacing: .1em; text-transform: uppercase; white-space: nowrap;
        }
        .oc-table td { padding: 12px 14px; border-top: 1px solid var(--line); vertical-align: top; }
        .oc-table tbody tr:hover { background: #fffdf8; }

        .oc-import {
          border: 1px solid var(--gold-soft); border-radius: 18px;
          background: linear-gradient(180deg, #fffdf8, #fbf5e9); padding: 20px;
          display: grid; gap: 14px;
        }
        .oc-import-title { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 22px; color: var(--navy); }
        .oc-import-text { margin: 0; font-size: 13.5px; }
        .oc-import-select { max-width: 420px; }
        .oc-import-works { display: grid; gap: 12px; }
        .oc-import-work { border: 1px solid var(--line); border-radius: 14px; background: #fff; padding: 14px; display: grid; gap: 10px; }
        .oc-import-file { display: flex; gap: 9px; align-items: center; font-size: 14px; }
        .oc-import-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
        .oc-import-actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }

        @media (max-width: 900px) {
          .oc-grid { grid-template-columns: 1fr; }
          .oc-hero { grid-row: auto; }
        }
        @media (max-width: 720px) {
          .oc-wrap { padding: 18px; border-radius: 22px; }
          .oc-topcount { margin-left: 0; flex-basis: 100%; order: 3; }
          .oc-newbtn { margin-left: auto; }
          .oc-search { margin-left: 0; max-width: none; flex-basis: 100%; }
          .oc-card, .oc-hero, .oc-create, .oc-detail { padding: 20px; }
          .oc-card-links { margin-left: 0; }
          .oc-responses-head .oc-btn { margin-left: 0; }
          .oc-fab {
            display: inline-flex; position: fixed; right: 18px; bottom: 18px; z-index: 40;
            padding: 13px 22px; font-size: 14px;
          }
        }
      `}</style>
    </div>
  );
}
