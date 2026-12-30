"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import Link from "next/link";
import { archiveToolDocument, deleteToolArchive } from "@/lib/tool-archive";

// Exhibition Planner — plan one exhibition: title, concept, curatorial
// statement, dates, artwork selection from the user's own works, room
// assignment, artwork sequence (up/down), wall labels (auto-generated
// from artwork data, editable), installation checklist, team assignments
// and installation notes. The whole plan persists as one SavedWork row
// (kind "exhibition-plan") via /api/saved-work, so several plans can be
// kept side by side. Export is a real print-to-PDF (window.print() + a
// print stylesheet, one clean printable view).
//
// Design v2 (maquette 07): warm gallery white, Lakisa night blue
// #203E64, Lakisa gold, no green. The room elevation is the hero:
// numbered frames at each artwork's real proportions on the main wall,
// works to place and a discreet checklist beside it, a mini floor plan
// strip below, concept / sequence / rooms / team / notes folded.
// Component styles live in the <style> block at the bottom of this
// file so globals.css stays untouched.

export type PlannerArtwork = {
  id: string;
  title: string;
  artist: string;
  year: string;
  medium: string;
  dimensions: string;
  description: string;
  imageUrl: string | null;
  exhibitionId: string;
  exhibitionTitle: string;
};

type PlanItem = { artworkId: string; room: string; label: string };
type ChecklistItem = { id: string; text: string; done: boolean };
type TeamMember = { id: string; name: string; role: string; task: string };

type PlanData = {
  title: string;
  concept: string;
  statement: string;
  venue: string;
  startDate: string;
  endDate: string;
  rooms: string[];
  items: PlanItem[];
  checklist: ChecklistItem[];
  team: TeamMember[];
  notes: string;
};

type SavedPlan = { id: string; title: string; data: PlanData; updatedAt: string };

const EMPTY_PLAN: PlanData = {
  title: "",
  concept: "",
  statement: "",
  venue: "",
  startDate: "",
  endDate: "",
  rooms: ["Main Room"],
  items: [],
  checklist: [],
  team: [],
  notes: "",
};

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function autoLabel(a: PlannerArtwork): string {
  const bits = [a.title, a.artist, a.year].filter(Boolean);
  const head = bits.join(", ");
  const tail = [a.medium, a.dimensions].filter(Boolean).join(" · ");
  return tail ? `${head}\n${tail}` : head;
}

function parsePlan(raw: unknown): PlanData {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const rooms = Array.isArray(r.rooms) ? r.rooms.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  const items = Array.isArray(r.items)
    ? r.items
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof x.artworkId === "string")
        .map((x) => ({ artworkId: x.artworkId as string, room: str(x.room) || "Main Room", label: str(x.label) }))
    : [];
  const checklist = Array.isArray(r.checklist)
    ? r.checklist
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof x.text === "string")
        .map((x) => ({ id: str(x.id) || uid(), text: x.text as string, done: x.done === true }))
    : [];
  const team = Array.isArray(r.team)
    ? r.team
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((x) => ({ id: str(x.id) || uid(), name: str(x.name), role: str(x.role), task: str(x.task) }))
    : [];
  return {
    title: str(r.title),
    concept: str(r.concept),
    statement: str(r.statement),
    venue: str(r.venue),
    startDate: str(r.startDate),
    endDate: str(r.endDate),
    rooms: rooms.length > 0 ? rooms : ["Main Room"],
    items,
    checklist,
    team,
    notes: str(r.notes),
  };
}

export default function ExhibitionPlanner({ artworks }: { artworks: PlannerArtwork[] }) {
  const [plans, setPlans] = useState<SavedPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState<string | null>(null);

  const [currentId, setCurrentId] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanData>(EMPTY_PLAN);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [creatingExhibition, setCreatingExhibition] = useState(false);
  const [createdExhibition, setCreatedExhibition] = useState<{ id: string; title: string } | null>(null);

  // Picker / rooms / checklist / team inputs.
  const [pickerQuery, setPickerQuery] = useState("");
  const [newRoom, setNewRoom] = useState("");
  const [newChecklist, setNewChecklist] = useState("");
  const [newMember, setNewMember] = useState({ name: "", role: "", task: "" });

  const byId = useMemo(() => new Map(artworks.map((a) => [a.id, a])), [artworks]);

  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError(null);
    try {
      const res = await fetch("/api/saved-work?kind=exhibition-plan");
      if (!res.ok) throw new Error("fetch");
      const json = (await res.json()) as { saved?: { id: string; title: string; data: unknown; updatedAt: string }[] };
      setPlans(
        (json.saved ?? []).map((row) => ({
          id: row.id,
          title: row.title,
          data: parsePlan(row.data),
          updatedAt: row.updatedAt,
        })),
      );
    } catch {
      setPlansError("Could not load your saved plans. Check your connection and refresh the page.");
    } finally {
      setPlansLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const update = useCallback((patch: Partial<PlanData>) => {
    setPlan((p) => ({ ...p, ...patch }));
    setDirty(true);
    setStatus(null);
  }, []);

  const newPlan = () => {
    setCurrentId(null);
    setPlan(EMPTY_PLAN);
    setDirty(false);
    setStatus(null);
    setError(null);
    setConfirmDeleteId(null);
    setCreatedExhibition(null);
  };

  const openPlan = (p: SavedPlan) => {
    setCurrentId(p.id);
    setPlan(p.data);
    setDirty(false);
    setStatus(null);
    setError(null);
    setConfirmDeleteId(null);
    setCreatedExhibition(null);
  };

  // Turn the plan into a real exhibition: creates an empty exhibition
  // with the plan title through the same route the Create hub uses,
  // then links straight into the editor to hang the works.
  const createRealExhibition = async () => {
    const title = plan.title.trim();
    if (!title || creatingExhibition) return;
    setCreatingExhibition(true);
    setError(null);
    try {
      const res = await fetch("/api/exhibitions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const json = (await res.json().catch(() => null)) as {
        exhibition?: { id: string; title: string };
        error?: string;
      } | null;
      if (!res.ok || !json?.exhibition) throw new Error(json?.error ?? "create");
      setCreatedExhibition({ id: json.exhibition.id, title: json.exhibition.title });
      setStatus(`Exhibition “${json.exhibition.title}” created. Open it in the editor to hang your works.`);
    } catch {
      setError("Could not create the exhibition. Check your connection and try again, or create it from the Create page.");
    } finally {
      setCreatingExhibition(false);
    }
  };

  const savePlan = async () => {
    const title = plan.title.trim() || "Untitled exhibition";
    setSaving(true);
    setStatus(null);
    setError(null);
    try {
      const data = { ...plan, title };
      const res = await fetch("/api/saved-work", {
        method: currentId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          currentId ? { id: currentId, title, data } : { kind: "exhibition-plan", title, data },
        ),
      });
      if (!res.ok) throw new Error("save");
      const json = (await res.json()) as { saved?: { id: string; title: string; updatedAt: string } };
      if (json.saved) {
        if (!currentId) setCurrentId(json.saved.id);
        setPlan((p) => ({ ...p, title }));
      }
      setDirty(false);
      setStatus(`Plan “${title}” saved.`);
      // R2 archive copy, same mechanism as Atelier designs (best-effort).
      const archiveId = json.saved?.id ?? currentId;
      if (archiveId) {
        const archived = await archiveToolDocument("exhibition-plan", archiveId, data);
        if (archived.archived) setStatus(`Plan “${title}” saved. Archived in your account.`);
      }
      await loadPlans();
    } catch {
      setError("Could not save the plan. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const deletePlan = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/saved-work?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete");
      await deleteToolArchive("exhibition-plan", id);
      setConfirmDeleteId(null);
      if (currentId === id) newPlan();
      setStatus("Plan deleted.");
      await loadPlans();
    } catch {
      setError("Could not delete the plan. Check your connection and try again.");
    }
  };

  // --- Artwork selection / sequence / rooms --------------------------------
  const selectedIds = useMemo(() => new Set(plan.items.map((i) => i.artworkId)), [plan.items]);

  const pickerList = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    return artworks.filter((a) => !q || `${a.title} ${a.artist}`.toLowerCase().includes(q));
  }, [artworks, pickerQuery]);

  const toggleArtwork = (a: PlannerArtwork) => {
    if (selectedIds.has(a.id)) {
      update({ items: plan.items.filter((i) => i.artworkId !== a.id) });
    } else {
      update({
        items: [...plan.items, { artworkId: a.id, room: plan.rooms[0] ?? "Main Room", label: autoLabel(a) }],
      });
    }
  };

  const moveItem = (index: number, dir: -1 | 1) => {
    const next = [...plan.items];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    update({ items: next });
  };

  const setItem = (index: number, patch: Partial<PlanItem>) => {
    const next = plan.items.map((item, i) => (i === index ? { ...item, ...patch } : item));
    update({ items: next });
  };

  const addRoom = () => {
    const name = newRoom.trim();
    if (!name || plan.rooms.includes(name)) return;
    update({ rooms: [...plan.rooms, name] });
    setNewRoom("");
  };

  const removeRoom = (name: string) => {
    if (plan.rooms.length <= 1) return;
    const rooms = plan.rooms.filter((r) => r !== name);
    const items = plan.items.map((i) => (i.room === name ? { ...i, room: rooms[0] } : i));
    update({ rooms, items });
  };

  // --- Checklist / team ------------------------------------------------------
  const addChecklistItem = () => {
    const text = newChecklist.trim();
    if (!text) return;
    update({ checklist: [...plan.checklist, { id: uid(), text, done: false }] });
    setNewChecklist("");
  };

  const toggleChecklist = (id: string) => {
    update({ checklist: plan.checklist.map((c) => (c.id === id ? { ...c, done: !c.done } : c)) });
  };

  const removeChecklist = (id: string) => {
    update({ checklist: plan.checklist.filter((c) => c.id !== id) });
  };

  const addMember = () => {
    if (!newMember.name.trim() && !newMember.role.trim() && !newMember.task.trim()) return;
    update({ team: [...plan.team, { id: uid(), ...newMember }] });
    setNewMember({ name: "", role: "", task: "" });
  };

  const removeMember = (id: string) => {
    update({ team: plan.team.filter((m) => m.id !== id) });
  };

  const doneCount = plan.checklist.filter((c) => c.done).length;

  const printPlan = useCallback(() => {
    setStatus("In the print dialog, choose “Save as PDF”, A4 portrait, and turn off headers and footers.");
    window.print();
  }, []);

  const dateRange =
    plan.startDate || plan.endDate
      ? [plan.startDate, plan.endDate].filter(Boolean).join(" to ")
      : "Dates to confirm";

  // --- v2 presentation state (UI only; plan data and logic unchanged) ---
  const [activeRoom, setActiveRoom] = useState<string | null>(null);
  const room =
    activeRoom && plan.rooms.includes(activeRoom) ? activeRoom : plan.rooms[0] ?? "Main Room";
  const roomItems = plan.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.room === room);
  const toPlace = pickerList.filter((a) => !selectedIds.has(a.id));
  const placedCount = plan.items.length;

  // Honest frame size from the artwork's real dimensions when known
  // ("130 × 94 cm" reads height × width); otherwise a neutral portrait.
  const frameStyle = (a: PlannerArtwork): CSSProperties => {
    const m = a.dimensions.match(/(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)/i);
    if (!m) return { aspectRatio: "3 / 4", height: 190 };
    const h = parseFloat(m[1].replace(",", "."));
    const w = parseFloat(m[2].replace(",", "."));
    if (!h || !w) return { aspectRatio: "3 / 4", height: 190 };
    return {
      aspectRatio: `${w} / ${h}`,
      height: Math.round(Math.min(248, Math.max(140, h * 1.75))),
    };
  };

  const roomCounts = plan.rooms.map((r) => ({
    name: r,
    count: plan.items.filter((i) => i.room === r).length,
  }));
  const planWeight = roomCounts.reduce((s, r) => s + Math.max(1.4, r.count), 0);

  return (
    <div className="ep">
      {/* Saved plans, discreet */}
      <section className="ep-plans ep-screen" aria-label="Saved exhibition plans">
        <span className="ep-eyebrow">Your plans</span>
        {plansLoading ? (
          <span className="ep-muted">Loading…</span>
        ) : plansError ? (
          <span className="ep-error" role="alert">{plansError}</span>
        ) : plans.length === 0 ? (
          <span className="ep-muted">No plans saved yet. Start below and save.</span>
        ) : (
          plans.map((p) => (
            <span key={p.id} className="ep-plan-chip-wrap">
              <button
                type="button"
                className={currentId === p.id ? "ep-chip ep-chip-on" : "ep-chip"}
                onClick={() => openPlan(p)}
                title={`${p.data.items.length} work${p.data.items.length === 1 ? "" : "s"}${p.data.startDate ? ` · ${p.data.startDate}` : ""}`}
              >
                {p.title}
              </button>
              {confirmDeleteId === p.id ? (
                <span className="ep-inline-confirm">
                  Delete?
                  <button type="button" className="ep-chip ep-chip-danger" onClick={() => void deletePlan(p.id)}>
                    Yes, delete
                  </button>
                  <button type="button" className="ep-chip" onClick={() => setConfirmDeleteId(null)}>
                    Keep it
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="ep-chip-x"
                  onClick={() => setConfirmDeleteId(p.id)}
                  aria-label={`Delete plan ${p.title}`}
                >
                  ×
                </button>
              )}
            </span>
          ))
        )}
        <button type="button" className="ep-btn ep-btn-small" onClick={newPlan}>
          + New plan
        </button>
      </section>

      {status && <p className="ep-status ep-screen" role="status">{status}</p>}
      {error && <p className="ep-error ep-screen" role="alert">{error}</p>}

      {/* Essentials: title, venue, dates, room tabs */}
      <header className="ep-head ep-screen">
        <div className="ep-head-main">
          <span className="ep-eyebrow ep-eyebrow-gold">Exhibition plan</span>
          <input
            type="text"
            className="ep-title-input"
            value={plan.title}
            placeholder="Exhibition title"
            aria-label="Exhibition title"
            onChange={(e) => update({ title: e.target.value })}
          />
          <div className="ep-meta">
            <input
              type="text"
              className="ep-meta-input"
              value={plan.venue}
              placeholder="Gallery, city…"
              aria-label="Venue"
              onChange={(e) => update({ venue: e.target.value })}
            />
            <span className="ep-meta-sep" aria-hidden="true">·</span>
            <label className="ep-meta-date">
              Opens
              <input type="date" value={plan.startDate} onChange={(e) => update({ startDate: e.target.value })} />
            </label>
            <label className="ep-meta-date">
              Closes
              <input type="date" value={plan.endDate} onChange={(e) => update({ endDate: e.target.value })} />
            </label>
            <span className="ep-meta-sep" aria-hidden="true">·</span>
            <span className="ep-muted">
              {placedCount} work{placedCount === 1 ? "" : "s"} in the plan
            </span>
          </div>
        </div>
        <nav className="ep-room-tabs" aria-label="Rooms">
          {plan.rooms.map((r) => (
            <button
              key={r}
              type="button"
              className={r === room ? "ep-tab ep-tab-on" : "ep-tab"}
              aria-pressed={r === room}
              onClick={() => setActiveRoom(r)}
            >
              {r}
            </button>
          ))}
        </nav>
      </header>

      {/* Hero: room elevation + to-place + checklist */}
      <div className="ep-hero ep-screen">
        <section className="ep-wall-card" aria-label={`Elevation of ${room}`}>
          <div className="ep-wall">
            <span className="ep-wall-chip">
              <span className="ep-dot" aria-hidden="true" /> Main wall · {room}
            </span>
            {roomItems.length === 0 ? (
              <div className="ep-wall-empty">
                <div className="ep-ghost-frames" aria-hidden="true">
                  <span /><span className="ep-ghost-tall" /><span />
                </div>
                <p>
                  <strong>Nothing hung in {room} yet.</strong>
                  Place works from the list{placedCount > 0 ? ", or assign placed works to this room in the sequence below" : ""} and they will appear on this wall, numbered in hanging order.
                </p>
              </div>
            ) : (
              <div className="ep-frames">
                {roomItems.map(({ item, index }) => {
                  const a = byId.get(item.artworkId);
                  if (!a) return null;
                  return (
                    <figure key={item.artworkId} className="ep-frame-wrap">
                      <span className="ep-spot" aria-hidden="true" />
                      <span className="ep-frame" style={frameStyle(a)}>
                        <span className="ep-num" aria-label={`Number ${index + 1}`}>{index + 1}</span>
                        {a.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={a.imageUrl} alt={a.title} loading="lazy" />
                        ) : (
                          <span className="ep-frame-blank">{a.title}</span>
                        )}
                      </span>
                      <figcaption className="ep-caption">
                        <strong>{a.title}{a.year ? `, ${a.year}` : ""}</strong>
                        {[a.medium, a.dimensions].filter(Boolean).length > 0 && (
                          <span>{[a.medium, a.dimensions].filter(Boolean).join(" · ")}</span>
                        )}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            )}
            <div className="ep-floor" aria-hidden="true">
              <span className="ep-bench" />
            </div>
          </div>
        </section>

        <aside className="ep-side">
          <section aria-label="Artworks to place">
            <h2 className="ep-side-title">To place</h2>
            <input
              type="search"
              className="ep-search"
              placeholder="Search your artworks…"
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              aria-label="Search your artworks"
            />
            <ul className="ep-toplace">
              {toPlace.map((a) => (
                <li key={a.id} className="ep-place-card">
                  {a.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={a.imageUrl} alt="" className="ep-thumb" loading="lazy" />
                  ) : (
                    <span className="ep-thumb ep-thumb-blank" aria-hidden="true" />
                  )}
                  <span className="ep-place-text">
                    <strong>{a.title}</strong>
                    <span>
                      {[a.dimensions, a.artist].filter(Boolean).join(" · ") ||
                        a.exhibitionTitle}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="ep-btn ep-btn-small"
                    onClick={() => toggleArtwork(a)}
                    aria-label={`Place ${a.title} in the plan`}
                  >
                    Place
                  </button>
                </li>
              ))}
              {toPlace.length === 0 && (
                <li className="ep-muted">
                  {pickerQuery.trim()
                    ? "No unplaced artworks match that search."
                    : "Every artwork is placed. Manage order and rooms in the sequence below."}
                </li>
              )}
            </ul>
          </section>

          <section className="ep-check-card" aria-label="Installation checklist">
            <h2 className="ep-check-title">
              Before hanging
              <span>{doneCount}/{plan.checklist.length}</span>
            </h2>
            <ul className="ep-checklist">
              {plan.checklist.map((c) => (
                <li key={c.id}>
                  <label className={c.done ? "ep-check ep-check-done" : "ep-check"}>
                    <input type="checkbox" checked={c.done} onChange={() => toggleChecklist(c.id)} />
                    <span>{c.text}</span>
                  </label>
                  <button type="button" className="ep-remove" onClick={() => removeChecklist(c.id)} aria-label={`Remove “${c.text}”`}>
                    ×
                  </button>
                </li>
              ))}
              {plan.checklist.length === 0 && (
                <li className="ep-muted">Nothing on the list yet, e.g. “Hang the large works first”.</li>
              )}
            </ul>
            <div className="ep-inline-add">
              <input
                type="text"
                placeholder="Add a task…"
                value={newChecklist}
                onChange={(e) => setNewChecklist(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addChecklistItem();
                  }
                }}
                aria-label="Add a checklist item"
              />
              <button type="button" className="ep-btn ep-btn-small" onClick={addChecklistItem} disabled={!newChecklist.trim()}>
                Add
              </button>
            </div>
          </section>
        </aside>
      </div>

      {/* Mini plan strip + actions */}
      <section className="ep-strip ep-screen" aria-label="Plan overview and actions">
        <svg className="ep-miniplan" viewBox="0 0 320 74" role="img" aria-label={`Floor plan: ${roomCounts.map((r) => `${r.name}, ${r.count} works`).join("; ")}`}>
          {(() => {
            let x = 2;
            return roomCounts.map((r) => {
              const w = Math.max(44, (Math.max(1.4, r.count) / planWeight) * 312);
              const rx = x;
              x += w + 4;
              const ticks = Math.min(r.count, 8);
              return (
                <g key={r.name}>
                  <rect x={rx} y={8} width={w} height={52} className={r.name === room ? "ep-mp-room ep-mp-on" : "ep-mp-room"} />
                  {Array.from({ length: ticks }).map((_, i) => (
                    <rect
                      key={i}
                      x={rx + 8 + i * ((w - 24) / Math.max(1, ticks - 1 || 1))}
                      y={2}
                      width={14}
                      height={5}
                      className="ep-mp-tick"
                    />
                  ))}
                  <text x={rx + w / 2} y={40} textAnchor="middle" className="ep-mp-label">
                    {r.name}
                  </text>
                </g>
              );
            });
          })()}
        </svg>
        <div className="ep-strip-text">
          <strong>
            {placedCount} work{placedCount === 1 ? "" : "s"} placed
            {artworks.length > 0 ? ` of ${artworks.length}` : ""}
          </strong>
          <span>
            {toPlace.length > 0
              ? `${room} holds ${roomItems.length}. ${artworks.length - placedCount} still to place.`
              : `${room} holds ${roomItems.length}. The hang is complete on paper.`}
          </span>
        </div>
        <div className="ep-actions">
          <a className="ep-btn" href="#ep-sequence">Wall labels</a>
          <button type="button" className="ep-btn" onClick={printPlan}>
            Export PDF
          </button>
          <button
            type="button"
            className="ep-btn"
            onClick={() => void createRealExhibition()}
            disabled={!plan.title.trim() || creatingExhibition}
          >
            {creatingExhibition ? "Creating…" : "Create the real exhibition"}
          </button>
          {createdExhibition && (
            <Link className="ep-btn" href={`/editor/${createdExhibition.id}`}>
              Open “{createdExhibition.title}” in the editor
            </Link>
          )}
          <button type="button" className="ep-btn ep-btn-navy" onClick={() => void savePlan()} disabled={saving}>
            {saving ? "Saving…" : dirty ? "Save plan" : currentId ? "Saved" : "Save plan"}
          </button>
          {dirty && <span className="ep-muted">Unsaved changes.</span>}
        </div>
      </section>

      {/* Folded details */}
      <details className="ep-fold ep-screen">
        <summary>
          Concept &amp; curatorial statement
          <span>{plan.concept || plan.statement ? "Written" : "Empty"}</span>
        </summary>
        <div className="ep-fold-body">
          <label className="ep-field">
            <span>Concept</span>
            <textarea
              rows={3}
              value={plan.concept}
              placeholder="The idea in a few sentences: what the show is about and why now."
              onChange={(e) => update({ concept: e.target.value })}
            />
          </label>
          <label className="ep-field">
            <span>Curatorial statement</span>
            <textarea
              rows={5}
              value={plan.statement}
              placeholder="The longer text for the wall, the catalogue and the press release."
              onChange={(e) => update({ statement: e.target.value })}
            />
          </label>
        </div>
      </details>

      <details className="ep-fold ep-screen" id="ep-sequence" key={placedCount > 0 ? "seq-open" : "seq-closed"} open={placedCount > 0}>
        <summary>
          Sequence &amp; wall labels
          <span>{placedCount} work{placedCount === 1 ? "" : "s"}</span>
        </summary>
        <div className="ep-fold-body">
          {plan.items.length === 0 ? (
            <p className="ep-muted">No artworks placed yet. Place works above and they will appear here in hanging order.</p>
          ) : (
            <ol className="ep-sequence">
              {plan.items.map((item, i) => {
                const a = byId.get(item.artworkId);
                if (!a) return null;
                return (
                  <li key={item.artworkId} className="ep-seq-item">
                    <span className="ep-seq-num">{i + 1}</span>
                    {a.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={a.imageUrl} alt="" className="ep-thumb ep-thumb-lg" loading="lazy" />
                    ) : (
                      <span className="ep-thumb ep-thumb-lg ep-thumb-blank" aria-hidden="true" />
                    )}
                    <div className="ep-seq-body">
                      <strong>{a.title}</strong>
                      <span className="ep-muted">
                        {[a.artist, a.year, a.medium, a.dimensions].filter(Boolean).join(" · ")}
                      </span>
                      <div className="ep-seq-fields">
                        <label className="ep-field">
                          <span>Room</span>
                          <select value={item.room} onChange={(e) => setItem(i, { room: e.target.value })}>
                            {plan.rooms.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="ep-field ep-field-grow">
                          <span>Wall label</span>
                          <textarea
                            rows={2}
                            value={item.label}
                            onChange={(e) => setItem(i, { label: e.target.value })}
                          />
                        </label>
                      </div>
                      <button
                        type="button"
                        className="ep-link-btn"
                        onClick={() => setItem(i, { label: autoLabel(a) })}
                      >
                        Reset label to auto-generated text
                      </button>
                    </div>
                    <div className="ep-seq-order">
                      <button type="button" onClick={() => moveItem(i, -1)} disabled={i === 0} aria-label={`Move ${a.title} earlier`}>
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(i, 1)}
                        disabled={i === plan.items.length - 1}
                        aria-label={`Move ${a.title} later`}
                      >
                        ↓
                      </button>
                      <button type="button" className="ep-remove" onClick={() => toggleArtwork(a)} aria-label={`Remove ${a.title} from the plan`}>
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </details>

      <details className="ep-fold ep-screen">
        <summary>
          Rooms, team &amp; installation notes
          <span>
            {plan.rooms.length} room{plan.rooms.length === 1 ? "" : "s"} · {plan.team.length} assigned
          </span>
        </summary>
        <div className="ep-fold-body ep-fold-grid">
          <section aria-label="Rooms">
            <h3>Rooms</h3>
            <p className="ep-muted">Name the rooms of the venue, then assign each artwork in the sequence.</p>
            <div className="ep-rooms">
              {plan.rooms.map((r) => (
                <span key={r} className="ep-room-chip">
                  {r}
                  {plan.rooms.length > 1 && (
                    <button type="button" onClick={() => removeRoom(r)} aria-label={`Remove room ${r}`}>
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
            <div className="ep-inline-add">
              <input
                type="text"
                placeholder="Add a room…"
                value={newRoom}
                onChange={(e) => setNewRoom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addRoom();
                  }
                }}
                aria-label="Add a room"
              />
              <button type="button" className="ep-btn ep-btn-small" onClick={addRoom} disabled={!newRoom.trim()}>
                Add room
              </button>
            </div>
          </section>

          <section aria-label="Team assignments">
            <h3>Team · {plan.team.length}</h3>
            <ul className="ep-team">
              {plan.team.map((m) => (
                <li key={m.id}>
                  <strong>{m.name || "Unnamed"}</strong>
                  <span>{[m.role, m.task].filter(Boolean).join(", ")}</span>
                  <button type="button" className="ep-remove" onClick={() => removeMember(m.id)} aria-label={`Remove ${m.name || "team member"}`}>
                    ×
                  </button>
                </li>
              ))}
              {plan.team.length === 0 && <li className="ep-muted">No one assigned yet.</li>}
            </ul>
            <div className="ep-team-form">
              <input
                type="text"
                placeholder="Name"
                value={newMember.name}
                onChange={(e) => setNewMember((m) => ({ ...m, name: e.target.value }))}
                aria-label="Team member name"
              />
              <input
                type="text"
                placeholder="Role"
                value={newMember.role}
                onChange={(e) => setNewMember((m) => ({ ...m, role: e.target.value }))}
                aria-label="Team member role"
              />
              <input
                type="text"
                placeholder="Task"
                value={newMember.task}
                onChange={(e) => setNewMember((m) => ({ ...m, task: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addMember();
                  }
                }}
                aria-label="Team member task"
              />
              <button type="button" className="ep-btn ep-btn-small" onClick={addMember}>
                Add person
              </button>
            </div>
          </section>

          <section aria-label="Installation notes" className="ep-notes">
            <h3>Installation notes</h3>
            <label className="ep-field">
              <span>Notes for the install team</span>
              <textarea
                rows={4}
                value={plan.notes}
                placeholder="Hanging heights, lighting, transport, what must not be rushed…"
                onChange={(e) => update({ notes: e.target.value })}
              />
            </label>
            <p className="ep-muted ep-hint">
              “Export PDF” opens your browser’s print dialog, choose <strong>Save as PDF</strong>, paper size A4,
              portrait, and turn off headers and footers for a clean one-document plan.
            </p>
            <p className="ep-muted ep-hint">
              A plan is not an exhibition yet. “Create the real exhibition” makes an empty exhibition with
              this plan’s title and opens the way into the editor, where you hang the works for real. You can
              also start from <Link href="/create">Create</Link> or see everything in{" "}
              <Link href="/exhibitions">your exhibitions</Link>.
            </p>
          </section>
        </div>
      </details>

      {/* Print-only view */}
      <div className="ep-print" aria-hidden="true">
        <h1>{plan.title || "Untitled exhibition"}</h1>
        <p className="ep-print-meta">
          {plan.venue ? `${plan.venue} · ` : ""}
          {dateRange}
        </p>
        {plan.concept && (
          <>
            <h2>Concept</h2>
            <p>{plan.concept}</p>
          </>
        )}
        {plan.statement && (
          <>
            <h2>Curatorial statement</h2>
            <p>{plan.statement}</p>
          </>
        )}
        <h2>Works in order ({plan.items.length})</h2>
        {plan.items.length === 0 ? (
          <p>No artworks selected.</p>
        ) : (
          <ol>
            {plan.items.map((item, i) => {
              const a = byId.get(item.artworkId);
              if (!a) return null;
              return (
                <li key={item.artworkId}>
                  <strong>
                    {i + 1}. {a.title}
                  </strong>
                 , {item.room}
                  <br />
                  <span className="ep-print-label">{item.label}</span>
                </li>
              );
            })}
          </ol>
        )}
        <h2>Installation checklist ({doneCount}/{plan.checklist.length} done)</h2>
        {plan.checklist.length === 0 ? (
          <p>No checklist items.</p>
        ) : (
          <ul>
            {plan.checklist.map((c) => (
              <li key={c.id}>
                {c.done ? "☑" : "☐"} {c.text}
              </li>
            ))}
          </ul>
        )}
        <h2>Team</h2>
        {plan.team.length === 0 ? (
          <p>No team assignments.</p>
        ) : (
          <ul>
            {plan.team.map((m) => (
              <li key={m.id}>
                <strong>{m.name || "Unnamed"}</strong>
                {m.role ? `, ${m.role}` : ""}
                {m.task ? `: ${m.task}` : ""}
              </li>
            ))}
          </ul>
        )}
        {plan.notes && (
          <>
            <h2>Installation notes</h2>
            <p>{plan.notes}</p>
          </>
        )}
      </div>

      <style>{`
        /* Exhibition Planner v2 (maquette 07): the room elevation is the
           hero, numbered frames at their real proportions, works to
           place and a discreet checklist beside it, mini floor plan
           strip below, everything else folded. Warm gallery white,
           Lakisa night blue #203E64, Lakisa gold, no green. */
        .ep {
          --navy: #203e64; --gold: #b08d4f; --gold-soft: #d2af69;
          --paper: #faf7f1; --card: #ffffff; --line: #e8e0d2;
          --ink: #22344a; --muted: #6f7680; --surface-2: #f3eee3;
          display: grid; gap: 16px; color: var(--ink);
        }
        .ep-eyebrow { font-size: 11px; font-weight: 800; letter-spacing: .18em; text-transform: uppercase; color: var(--muted); }
        .ep-eyebrow-gold { color: var(--gold); }
        .ep-muted { color: var(--muted); font-size: 13px; margin: 0; line-height: 1.55; }
        .ep-error { color: #8a2f2f; font-size: 13.5px; margin: 0; }
        .ep-status { color: var(--navy); font-size: 13.5px; font-weight: 600; margin: 0; }
        .ep-btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 999px; background: #ffffff; color: var(--navy); padding: 7px 14px; font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; white-space: nowrap; text-decoration: none; }
        .ep-btn:hover:not(:disabled) { border-color: var(--gold-soft); }
        .ep-btn:disabled { opacity: .45; cursor: not-allowed; }
        .ep-btn-navy { background: var(--navy); border-color: var(--navy); color: #ffffff; }
        .ep-btn-small { padding: 5px 11px; font-size: 12px; }

        .ep-plans { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .ep-plan-chip-wrap { display: inline-flex; align-items: center; gap: 2px; }
        .ep-chip { border: 1px solid var(--line); background: #ffffff; color: var(--navy); border-radius: 999px; padding: 5px 12px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
        .ep-chip-on { background: var(--navy); border-color: var(--navy); color: #ffffff; }
        .ep-chip-danger { background: #8a2f2f; border-color: #8a2f2f; color: #ffffff; }
        .ep-chip-x { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 14px; padding: 2px 4px; }
        .ep-inline-confirm { display: inline-flex; align-items: center; gap: 6px; color: #8a2f2f; font-size: 12.5px; font-weight: 700; }

        .ep-head { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-end; justify-content: space-between; }
        .ep-head-main { display: grid; gap: 4px; min-width: min(560px, 100%); flex: 1; }
        .ep > *, .ep-head-main, .ep-side, .ep-wall-card { min-width: 0; }
        .ep-title-input { min-width: 0; font-family: "Fraunces", Georgia, serif; font-size: clamp(30px, 4.4vw, 44px); font-weight: 500; color: var(--ink); background: transparent; border: none; border-bottom: 1px solid transparent; padding: 0 0 2px; width: 100%; box-sizing: border-box; }
        .ep-title-input::placeholder { color: #c9c0ab; }
        .ep-title-input:focus { outline: none; border-bottom-color: var(--gold-soft); }
        .ep-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); }
        .ep-meta-input { font: inherit; font-size: 13.5px; color: var(--ink); background: transparent; border: none; border-bottom: 1px solid transparent; padding: 2px 0; width: 170px; }
        .ep-meta-input:focus { outline: none; border-bottom-color: var(--gold-soft); }
        .ep-meta-date { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
        .ep-meta-date input { font: inherit; font-size: 13px; font-weight: 400; text-transform: none; color: var(--ink); background: #ffffff; border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; }
        .ep-room-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
        .ep-tab { border: 1px solid var(--line); background: #ffffff; color: var(--muted); border-radius: 999px; padding: 7px 16px; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
        .ep-tab-on { background: var(--navy); border-color: var(--navy); color: #ffffff; }

        .ep-hero { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(290px, 1fr); gap: 22px; align-items: start; }
        .ep-wall-card { background: var(--paper); border: 1px solid var(--line); border-radius: 26px; padding: 14px; box-shadow: 0 24px 60px rgba(32,62,100,.08); }
        .ep-wall { position: relative; min-width: 0; border-radius: 18px; overflow: hidden; background: linear-gradient(180deg, #f7f2e7 0%, #f3ecdc 72%, #e9dfc9 72.2%, #e2d5ba 100%); min-height: 430px; display: flex; flex-direction: column; }
        .ep-wall-chip { position: absolute; top: 14px; left: 14px; z-index: 3; display: inline-flex; align-items: center; gap: 7px; background: rgba(255,255,255,.92); color: var(--navy); font-size: 12px; font-weight: 700; padding: 6px 13px; border-radius: 999px; box-shadow: 0 6px 16px rgba(32,62,100,.14); }
        .ep-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--gold); }
        .ep-frames { flex: 1; min-width: 0; max-width: 100%; box-sizing: border-box; display: flex; align-items: center; justify-content: center; gap: clamp(14px, 3vw, 34px); padding: 64px 26px 8px; overflow-x: auto; }
        .ep-frame-wrap { position: relative; margin: 0; display: grid; justify-items: center; gap: 10px; flex: none; }
        .ep-spot { position: absolute; top: -52px; left: 50%; transform: translateX(-50%); width: 130%; height: 120px; background: linear-gradient(180deg, rgba(210,175,105,.34), rgba(210,175,105,0)); clip-path: polygon(46% 0, 54% 0, 100% 100%, 0 100%); pointer-events: none; }
        .ep-frame-wrap::before { content: ""; position: absolute; top: -56px; left: 50%; transform: translateX(-50%); width: 9px; height: 9px; border-radius: 50%; background: var(--navy); }
        .ep-frame { position: relative; display: block; background: #ffffff; border: 1.5px solid var(--navy); padding: 7px; box-shadow: 0 16px 34px rgba(32,62,100,.20); box-sizing: border-box; }
        .ep-frame img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .ep-frame-blank { display: grid; place-items: center; width: 100%; height: 100%; background: var(--surface-2); color: var(--muted); font-family: "Fraunces", Georgia, serif; font-size: 15px; text-align: center; padding: 10px; box-sizing: border-box; }
        .ep-num { position: absolute; top: -11px; left: -11px; z-index: 2; width: 24px; height: 24px; border-radius: 50%; background: var(--gold); color: #ffffff; display: grid; place-items: center; font-size: 12.5px; font-weight: 800; box-shadow: 0 4px 10px rgba(32,62,100,.25); }
        .ep-caption { display: grid; justify-items: center; gap: 1px; background: rgba(255,255,255,.92); border-radius: 10px; padding: 6px 12px; box-shadow: 0 6px 16px rgba(32,62,100,.12); max-width: 210px; text-align: center; }
        .ep-caption strong { font-family: "Fraunces", Georgia, serif; font-weight: 600; font-size: 14px; color: var(--ink); line-height: 1.2; }
        .ep-caption span { font-size: 11.5px; color: var(--muted); }
        .ep-wall-empty { flex: 1; display: grid; place-items: center; align-content: center; gap: 18px; padding: 70px 30px 20px; text-align: center; }
        .ep-wall-empty p { margin: 0; max-width: 420px; color: var(--muted); font-size: 14px; line-height: 1.6; }
        .ep-wall-empty strong { display: block; font-family: "Fraunces", Georgia, serif; font-size: 22px; font-weight: 500; color: var(--navy); margin-bottom: 6px; }
        .ep-ghost-frames { display: flex; align-items: center; gap: 18px; }
        .ep-ghost-frames span { width: 84px; height: 112px; border: 1.5px dashed var(--gold-soft); background: rgba(255,255,255,.45); }
        .ep-ghost-frames .ep-ghost-tall { width: 104px; height: 142px; }
        .ep-floor { height: 74px; display: grid; place-items: start center; padding-top: 16px; }
        .ep-bench { position: relative; width: min(300px, 55%); height: 13px; border-radius: 7px; background: var(--navy); }
        .ep-bench::before, .ep-bench::after { content: ""; position: absolute; top: 13px; width: 9px; height: 24px; background: var(--navy); }
        .ep-bench::before { left: 26px; } .ep-bench::after { right: 26px; }

        .ep-side { display: grid; gap: 18px; }
        .ep-side-title { font-size: 11px; font-weight: 800; letter-spacing: .18em; text-transform: uppercase; color: var(--gold); margin: 2px 0 10px; }
        .ep-search { width: 100%; box-sizing: border-box; background: #ffffff; border: 1px solid var(--line); border-radius: 999px; padding: 8px 15px; font: inherit; font-size: 13.5px; color: var(--ink); margin-bottom: 10px; }
        .ep-search:focus { outline: none; border-color: var(--gold-soft); }
        .ep-toplace { list-style: none; margin: 0; padding: 0; display: grid; gap: 9px; max-height: 348px; overflow-y: auto; scrollbar-width: thin; }
        .ep-place-card { display: flex; align-items: center; gap: 12px; background: #ffffff; border: 1px solid var(--line); border-radius: 16px; padding: 9px 12px 9px 9px; }
        .ep-thumb { width: 48px; height: 48px; object-fit: cover; border-radius: 9px; border: 1px solid var(--line); flex: none; }
        .ep-thumb-lg { width: 64px; height: 64px; }
        .ep-thumb-blank { background: var(--surface-2); }
        .ep-place-text { flex: 1; min-width: 0; display: grid; gap: 1px; }
        .ep-place-text strong { font-family: "Fraunces", Georgia, serif; font-weight: 600; font-size: 16px; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .ep-place-text span { font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

        .ep-check-card { background: var(--surface-2); border: 1px solid var(--line); border-radius: 20px; padding: 16px 18px; }
        .ep-check-title { font-family: "Fraunces", Georgia, serif; font-size: 19px; font-weight: 600; color: var(--navy); margin: 0 0 10px; display: flex; justify-content: space-between; align-items: baseline; }
        .ep-check-title span { font-family: inherit; font-size: 13px; color: var(--gold); font-weight: 700; }
        .ep-checklist, .ep-team { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
        .ep-checklist li, .ep-team li { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
        .ep-check { display: flex; align-items: center; gap: 10px; flex: 1; cursor: pointer; min-width: 0; }
        .ep-check input { appearance: none; width: 19px; height: 19px; flex: none; border: 1.5px solid var(--gold-soft); border-radius: 5px; background: #ffffff; cursor: pointer; display: grid; place-items: center; margin: 0; }
        .ep-check input:checked { background: var(--gold); border-color: var(--gold); }
        .ep-check input:checked::after { content: "✓"; color: #ffffff; font-size: 12px; font-weight: 800; line-height: 1; }
        .ep-check-done span { text-decoration: line-through; color: var(--muted); }
        .ep-remove { background: none; border: none; color: #8a2f2f; font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; padding: 0; flex: none; }
        .ep-inline-add { display: flex; gap: 8px; }
        .ep-inline-add input, .ep-team-form input { flex: 1; min-width: 0; background: #ffffff; border: 1px solid var(--line); border-radius: 999px; padding: 7px 14px; font: inherit; font-size: 13.5px; color: var(--ink); box-sizing: border-box; }
        .ep-inline-add input:focus, .ep-team-form input:focus { outline: none; border-color: var(--gold-soft); }

        .ep-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 18px; background: #ffffff; border: 1px solid var(--line); border-radius: 22px; padding: 16px 20px; }
        .ep-miniplan { width: min(320px, 100%); height: auto; flex: none; }
        .ep-mp-room { fill: #ffffff; stroke: var(--navy); stroke-width: 1.6; }
        .ep-mp-on { fill: var(--paper); }
        .ep-mp-tick { fill: var(--gold-soft); }
        .ep-mp-label { font-size: 12.5px; fill: var(--navy); font-weight: 600; }
        .ep-strip-text { display: grid; gap: 2px; flex: 1; min-width: 200px; }
        .ep-strip-text strong { font-family: "Fraunces", Georgia, serif; font-size: 21px; font-weight: 600; color: var(--navy); }
        .ep-strip-text span { font-size: 13px; color: var(--muted); }
        .ep-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

        .ep-fold { background: #ffffff; border: 1px solid var(--line); border-radius: 20px; padding: 4px 20px; }
        .ep-fold > summary { list-style: none; cursor: pointer; display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 13px 0; font-family: "Fraunces", Georgia, serif; font-size: 18px; font-weight: 600; color: var(--navy); }
        .ep-fold > summary::-webkit-details-marker { display: none; }
        .ep-fold > summary span { font-family: "DM Sans", Arial, sans-serif; font-size: 12px; font-weight: 700; color: var(--gold); white-space: nowrap; }
        .ep-fold-body { padding: 2px 0 18px; }
        .ep-fold-body h3 { font-family: "Fraunces", Georgia, serif; font-size: 16px; color: var(--navy); margin: 0 0 8px; }
        .ep-fold-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
        .ep-notes { grid-column: 1 / -1; }
        .ep-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
        .ep-field > span { font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); font-weight: 800; }
        .ep-field input, .ep-field select, .ep-field textarea { background: #ffffff; border: 1px solid var(--line); border-radius: 12px; padding: 9px 13px; font: inherit; font-size: 14px; color: var(--ink); width: 100%; box-sizing: border-box; }
        .ep-field textarea { resize: vertical; }
        .ep-field input:focus, .ep-field select:focus, .ep-field textarea:focus { outline: none; border-color: var(--gold-soft); }
        .ep-hint { margin-top: 10px; }
        .ep-hint a { color: var(--navy); }

        .ep-rooms { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0 12px; }
        .ep-room-chip { display: inline-flex; align-items: center; gap: 6px; background: var(--surface-2); border: 1px solid var(--line); color: var(--navy); border-radius: 999px; padding: 4px 8px 4px 13px; font-size: 13px; font-weight: 600; }
        .ep-room-chip button { background: none; border: none; cursor: pointer; color: var(--muted); font-size: 15px; line-height: 1; padding: 0 2px; }
        .ep-team li strong { flex: none; }
        .ep-team li span { flex: 1; color: var(--muted); }
        .ep-team-form { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .ep-team-form input:nth-child(3) { grid-column: 1 / -1; }
        .ep-team-form .ep-btn { justify-self: start; }

        .ep-sequence { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
        .ep-seq-item { display: flex; gap: 14px; border: 1px solid var(--line); border-radius: 16px; padding: 14px; align-items: flex-start; background: var(--paper); }
        .ep-seq-num { width: 26px; height: 26px; flex: none; border-radius: 50%; background: var(--gold); color: #ffffff; display: grid; place-items: center; font-size: 13px; font-weight: 800; margin-top: 2px; }
        .ep-seq-body { flex: 1; min-width: 0; display: grid; gap: 4px; }
        .ep-seq-body > strong { font-family: "Fraunces", Georgia, serif; font-size: 17px; font-weight: 600; color: var(--ink); }
        .ep-seq-fields { display: flex; gap: 12px; margin-top: 6px; }
        .ep-seq-fields .ep-field { margin-bottom: 4px; }
        .ep-field-grow { flex: 1; }
        .ep-link-btn { background: none; border: none; padding: 0; font: inherit; font-size: 12.5px; font-weight: 600; color: var(--gold); cursor: pointer; text-align: left; text-decoration: underline; justify-self: start; }
        .ep-seq-order { display: flex; flex-direction: column; gap: 6px; flex: none; align-items: stretch; }
        .ep-seq-order button:not(.ep-remove) { background: #ffffff; border: 1px solid var(--line); border-radius: 999px; width: 32px; height: 28px; cursor: pointer; font-size: 13px; color: var(--navy); }
        .ep-seq-order button:disabled { opacity: .35; cursor: not-allowed; }
        .ep-seq-order .ep-remove { margin-top: 4px; }

        .ep-print { display: none; }
        @media (max-width: 960px) {
          .ep-hero { grid-template-columns: 1fr; }
          .ep-fold-grid { grid-template-columns: 1fr; }
        }
        @media (max-width: 640px) {
          .ep-title-input { font-size: 27px; }
          .ep-wall { min-height: 360px; }
          .ep-frames { padding: 58px 8px 6px; gap: 8px; }
          .ep-frame { height: 130px !important; }
          .ep-caption { max-width: 96px; padding: 5px 6px; }
          .ep-caption span { font-size: 10.5px; }
          .ep-meta-input { width: 130px; }
          .ep-actions { max-width: 100%; }
          .ep-caption strong { font-size: 12.5px; }
          .ep-seq-item { flex-wrap: wrap; }
          .ep-seq-fields { flex-direction: column; gap: 4px; }
          .ep-team-form { grid-template-columns: 1fr; }
          .ep-strip { padding: 14px 16px; }
          .ep-actions .ep-btn { padding: 6px 12px; }
        }
        @media print {
          body * { visibility: hidden; }
          .ep-print, .ep-print * { visibility: visible; }
          .ep-print { display: block; position: absolute; inset: 0; padding: 0; font-family: "DM Sans", Arial, sans-serif; color: #141414; font-size: 12pt; line-height: 1.5; }
          .ep-print h1 { font-family: Fraunces, Georgia, serif; font-size: 24pt; margin: 0 0 4pt; }
          .ep-print h2 { font-family: Fraunces, Georgia, serif; font-size: 14pt; margin: 18pt 0 6pt; border-bottom: 1px solid #000000; padding-bottom: 3pt; }
          .ep-print p { margin: 0 0 8pt; white-space: pre-wrap; }
          .ep-print-meta { color: #6b6455; }
          .ep-print ol, .ep-print ul { margin: 0 0 8pt; padding-left: 18pt; }
          .ep-print li { margin-bottom: 6pt; }
          .ep-print-label { white-space: pre-wrap; font-size: 11pt; color: #444; }
          @page { size: A4 portrait; margin: 18mm; }
        }
      `}</style>
    </div>
  );
}
