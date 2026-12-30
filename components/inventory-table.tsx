"use client";

import Link from "next/link";
import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { formatCurrency } from "@/lib/currency";

// Inventory (Nov 2026 search; design v2 30 Dec 2026, maquette
// 06 Inventory): warm gallery white, Lakisa night blue #203E64,
// Lakisa gold, no green. The first visible work is the hero card
// with its cartel, the rest are artwork cards with status chips,
// discreet search, filter chips on the real statuses (listed /
// sold from the marketplace listing, exhibited from the exhibition
// being public), and the collection value in large serif in the
// footer bar. The search only filters the works on this page —
// title, medium, exhibition — it never searches the rest of the
// site. Every page has its own search. Prices are the asking price
// of the user's own listing when one exists; the total sums those
// priced listings per currency, nothing is invented for unpriced
// works. Export downloads the visible rows as CSV, client-side.
// Component styles live in the <style> block at the bottom of this
// file so globals.css and the other tools stay untouched.
export type InventoryArtwork = {
  id: string;
  title: string;
  medium: string;
  dimensions: string;
  year: string;
  imageUrl: string | null;
  value: { price: number; currency: string; status: string } | null;
  exhibition: { id: string; title: string; status: string };
};

type Filter = "all" | "available" | "sold" | "exhibited";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "available", label: "Available" },
  { value: "sold", label: "Sold" },
  { value: "exhibited", label: "Exhibited" },
];

function matchesFilter(artwork: InventoryArtwork, filter: Filter): boolean {
  if (filter === "available") return artwork.value?.status === "active";
  if (filter === "sold") return artwork.value?.status === "sold";
  if (filter === "exhibited") return artwork.exhibition.status === "public";
  return true;
}

// The chip on the card: the listing state wins (sold, available,
// reserved, withdrawn, draft listing), otherwise whether the work
// is in a published exhibition or still in a draft.
function statusChip(artwork: InventoryArtwork): { label: string; tone: string } {
  const listing = artwork.value?.status;
  if (listing === "sold") return { label: "Sold", tone: "sold" };
  if (listing === "active") return { label: "Available", tone: "available" };
  if (listing === "reserved") return { label: "Reserved", tone: "exhibited" };
  if (listing === "withdrawn") return { label: "Withdrawn", tone: "sold" };
  if (artwork.exhibition.status === "public") return { label: "Exhibited", tone: "exhibited" };
  if (listing) return { label: "Draft listing", tone: "draft" };
  return { label: "Draft", tone: "draft" };
}

function metaLine(artwork: InventoryArtwork): string {
  return [artwork.medium, artwork.dimensions, artwork.year].filter(Boolean).join(" · ");
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function InventoryTable({ artworks }: { artworks: InventoryArtwork[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const needle = query.trim().toLowerCase();
  const visible = artworks.filter(
    (artwork) =>
      matchesFilter(artwork, filter) &&
      (needle === "" ||
        artwork.title.toLowerCase().includes(needle) ||
        artwork.medium.toLowerCase().includes(needle) ||
        artwork.exhibition.title.toLowerCase().includes(needle)),
  );

  const totals = useMemo(() => {
    const byCurrency = new Map<string, number>();
    for (const artwork of artworks) {
      if (!artwork.value) continue;
      byCurrency.set(
        artwork.value.currency,
        (byCurrency.get(artwork.value.currency) ?? 0) + artwork.value.price,
      );
    }
    return [...byCurrency.entries()].sort((a, b) => b[1] - a[1]);
  }, [artworks]);
  const pricedCount = artworks.filter((artwork) => artwork.value).length;
  const listedCount = artworks.filter((artwork) => artwork.value?.status === "active").length;
  const soldCount = artworks.filter((artwork) => artwork.value?.status === "sold").length;
  const exhibitedCount = artworks.filter(
    (artwork) => artwork.exhibition.status === "public",
  ).length;

  function exportCsv() {
    const header = ["Title", "Medium", "Dimensions", "Year", "Price", "Currency", "Listing status", "Exhibition", "Exhibition status"];
    const lines = visible.map((artwork) =>
      [
        artwork.title,
        artwork.medium,
        artwork.dimensions,
        artwork.year,
        artwork.value ? String(artwork.value.price) : "",
        artwork.value?.currency ?? "",
        artwork.value?.status ?? "not listed",
        artwork.exhibition.title,
        artwork.exhibition.status,
      ]
        .map(csvCell)
        .join(","),
    );
    const blob = new Blob([[header.map(csvCell).join(","), ...lines].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "lakisa-inventory.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const [hero, ...rest] = visible;

  return (
    <div className="inv-wrap">
      <div className="inv-toprow">
        <p className="inv-eyebrow">Inventory</p>
        <p className="inv-topcount">
          {artworks.length} artwork{artworks.length === 1 ? "" : "s"}
        </p>
      </div>

      <div className="inv-controls">
        <label className="inv-search">
          <Search size={15} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search a title…"
            aria-label="Search inventory by title, medium or exhibition"
          />
        </label>
        <div className="inv-filters" role="group" aria-label="Filter by status">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={filter === item.value ? "inv-chip inv-chip-on" : "inv-chip"}
              aria-pressed={filter === item.value}
              onClick={() => setFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {artworks.length === 0 ? (
        <section className="inv-empty">
          <h3>No artworks yet.</h3>
          <p>Open an exhibition in the editor and add your first work, it will show up here.</p>
          <Link href="/exhibitions" className="inv-btn inv-btn-navy">
            Go to your exhibitions
          </Link>
        </section>
      ) : visible.length === 0 ? (
        <section className="inv-empty">
          <h3>No artworks match.</h3>
          <p>Try a different search or filter, or clear them to see everything.</p>
          <button
            type="button"
            className="inv-btn"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            Clear search and filters
          </button>
        </section>
      ) : (
        <div className="inv-grid">
          {hero ? (
            <article className="inv-hero">
              {hero.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={hero.imageUrl} alt={hero.title} />
              ) : (
                <span className="inv-hero-empty" aria-hidden="true">
                  <strong>{hero.title}</strong>
                </span>
              )}
              <span className={`inv-status inv-status-${statusChip(hero).tone}`}>
                <i aria-hidden="true" />
                {statusChip(hero).label}
              </span>
              <div className="inv-cartel">
                <div>
                  <h2>
                    <Link href="/artworks">{hero.title}</Link>
                  </h2>
                  <p>{metaLine(hero)}</p>
                  <p className="inv-exhibition">
                    <Link href={`/editor/${hero.exhibition.id}`}>{hero.exhibition.title}</Link>
                    {" · "}
                    {hero.exhibition.status === "public" ? "Published" : "Draft"}
                  </p>
                </div>
                {hero.value ? (
                  <p className={`inv-hero-price${hero.value.status === "sold" ? " inv-price-sold" : ""}`}>
                    {formatCurrency(hero.value.price, hero.value.currency)}
                    {hero.value.status !== "active" && hero.value.status !== "sold" ? (
                      <small> ({hero.value.status})</small>
                    ) : null}
                  </p>
                ) : (
                  <p className="inv-not-listed">Not listed</p>
                )}
              </div>
            </article>
          ) : null}

          {rest.map((artwork) => {
            const chip = statusChip(artwork);
            return (
              <article key={artwork.id} className="inv-card">
                <div className="inv-card-art">
                  {artwork.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={artwork.imageUrl} alt={artwork.title} loading="lazy" />
                  ) : (
                    <span className="inv-card-empty" aria-hidden="true" />
                  )}
                </div>
                <div className="inv-card-body">
                  <h3>
                    <Link href="/artworks">{artwork.title}</Link>
                  </h3>
                  <p className="inv-meta">
                    {[artwork.dimensions, artwork.year].filter(Boolean).join(" · ")}
                    {artwork.medium ? ` · ${artwork.medium}` : ""}
                  </p>
                  <div className="inv-card-foot">
                    {artwork.value ? (
                      <span className={`inv-price${artwork.value.status === "sold" ? " inv-price-sold" : ""}`}>
                        {formatCurrency(artwork.value.price, artwork.value.currency)}
                        {artwork.value.status !== "active" && artwork.value.status !== "sold" ? (
                          <small> ({artwork.value.status})</small>
                        ) : null}
                      </span>
                    ) : (
                      <span className="inv-not-listed">Not listed</span>
                    )}
                    <span className={`inv-status inv-status-${chip.tone}`}>
                      <i aria-hidden="true" />
                      {chip.label}
                    </span>
                  </div>
                  <p className="inv-exhibition">
                    <Link href={`/editor/${artwork.exhibition.id}`}>{artwork.exhibition.title}</Link>
                    {" · "}
                    {artwork.exhibition.status === "public" ? "Published" : "Draft"}
                  </p>
                </div>
              </article>
            );
          })}

          <Link href="/exhibitions" className="inv-add-card">
            <span className="inv-add-plus" aria-hidden="true">
              <Plus size={20} />
            </span>
            <strong>Add an artwork</strong>
            <small>Photo, title, price, in your exhibition editor.</small>
          </Link>
        </div>
      )}

      <footer className="inv-totalbar">
        <div className="inv-total">
          <p className="inv-total-label">Collection value</p>
          {totals.length > 0 ? (
            <p className="inv-total-value">
              {totals.map(([currency, amount]) => formatCurrency(amount, currency)).join("  ·  ")}
            </p>
          ) : (
            <p className="inv-total-value">—</p>
          )}
          <p className="inv-total-note">
            {pricedCount > 0
              ? `Asking prices of ${pricedCount} priced listing${pricedCount === 1 ? "" : "s"}`
              : "No priced listings yet"}
          </p>
        </div>
        <p className="inv-counts">
          {listedCount} available · {exhibitedCount} exhibited · {soldCount} sold
        </p>
        <div className="inv-total-actions">
          <Link href="/exhibitions" className="inv-btn inv-btn-navy">
            <Plus size={14} aria-hidden="true" /> Add
          </Link>
          <button type="button" className="inv-btn" onClick={exportCsv} disabled={visible.length === 0}>
            Export
          </button>
        </div>
      </footer>

      <style>{`
        .inv-wrap {
          --navy: #203e64; --gold: #b08d4f; --gold-soft: #d2af69;
          --ink: #1d2733; --muted: #6f7680; --line: #e8e0d2;
          --surface-2: #f3ead9;
          display: grid; gap: 20px; color: var(--ink);
          background: #faf7f1; border: 1px solid var(--line); border-radius: 28px;
          padding: 26px; box-shadow: 0 24px 60px rgba(32,62,100,.08);
        }
        .inv-wrap > * { min-width: 0; }
        .inv-toprow { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; }
        .inv-eyebrow { margin: 0; color: var(--gold); font-size: 12px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; }
        .inv-topcount { margin: 0; color: var(--muted); font-size: 13px; }

        .inv-controls { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
        .inv-search {
          display: flex; align-items: center; gap: 8px; flex: 1 1 240px; max-width: 380px;
          background: #f1ece1; border: 1px solid transparent; border-radius: 999px;
          padding: 8px 16px; color: var(--muted);
        }
        .inv-search:focus-within { border-color: var(--gold-soft); background: #fff; }
        .inv-search input {
          border: 0; outline: 0; background: transparent; width: 100%;
          font: inherit; font-size: 13.5px; color: var(--ink);
        }
        .inv-filters { display: flex; gap: 8px; flex-wrap: wrap; }
        .inv-chip {
          border: 1px solid var(--line); background: #fff; color: var(--muted);
          border-radius: 999px; padding: 7px 16px; font: inherit; font-size: 13px;
          font-weight: 600; cursor: pointer;
        }
        .inv-chip:hover { color: var(--navy); border-color: var(--gold-soft); }
        .inv-chip-on { background: var(--navy); border-color: var(--navy); color: #fff; }
        .inv-chip-on:hover { color: #fff; }

        .inv-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }
        .inv-hero {
          position: relative; grid-row: span 2; border-radius: 20px; overflow: hidden;
          min-height: 560px; background: linear-gradient(160deg, #dbe7f2 0%, #f3ead9 58%, #e7dcc4 100%);
          box-shadow: 0 24px 50px rgba(32,62,100,.14);
        }
        .inv-hero > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
        .inv-hero-empty { position: absolute; inset: 0; display: grid; place-items: center; padding: 24px; text-align: center; }
        .inv-hero-empty strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 32px; color: var(--navy); }
        .inv-hero .inv-status { position: absolute; top: 16px; left: 16px; background: rgba(255,255,255,.92); }
        .inv-cartel {
          position: absolute; left: 16px; right: 16px; bottom: 16px;
          display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
          background: rgba(255,255,255,.96); border-radius: 16px; padding: 16px 20px;
          box-shadow: 0 14px 34px rgba(32,62,100,.16);
        }
        .inv-cartel h2 { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 27px; line-height: 1.12; overflow-wrap: anywhere; }
        .inv-cartel h2 a, .inv-card h3 a { color: inherit; text-decoration: none; }
        .inv-cartel h2 a:hover, .inv-card h3 a:hover { color: var(--navy); }
        .inv-cartel p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
        .inv-cartel .inv-hero-price {
          margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: 30px; line-height: 1; color: var(--navy); white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
        .inv-hero-price small, .inv-price small { font-size: 12px; color: var(--muted); }

        .inv-card {
          display: grid; grid-template-rows: auto 1fr; background: #fff;
          border: 1px solid var(--line); border-radius: 18px; overflow: hidden;
        }
        .inv-card-art { aspect-ratio: 4 / 3; background: var(--surface-2); }
        .inv-card-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .inv-card-empty { display: block; width: 100%; height: 100%; background: linear-gradient(160deg, #dbe7f2, #f3ead9); }
        .inv-card-body { display: grid; gap: 4px; align-content: start; padding: 14px 16px 16px; }
        .inv-card h3 { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 20px; line-height: 1.15; overflow-wrap: anywhere; }
        .inv-meta { margin: 0; color: var(--muted); font-size: 12.5px; }
        .inv-card-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 8px; }
        .inv-price { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 20px; color: var(--navy); font-variant-numeric: tabular-nums; }
        .inv-price-sold { color: #9a938a; text-decoration: line-through; }
        .inv-not-listed { color: var(--muted); font-size: 13px; white-space: nowrap; }
        .inv-exhibition { margin: 6px 0 0; color: var(--muted); font-size: 12px; }
        .inv-exhibition a { color: var(--navy); text-decoration: none; font-weight: 600; }
        .inv-exhibition a:hover { text-decoration: underline; }

        .inv-status {
          display: inline-flex; align-items: center; gap: 7px; flex: none;
          background: var(--surface-2); color: var(--navy); border-radius: 999px;
          padding: 5px 12px; font-size: 12px; font-weight: 600;
        }
        .inv-status i { width: 7px; height: 7px; border-radius: 50%; background: var(--navy); flex: none; }
        .inv-status-exhibited i { background: var(--gold); }
        .inv-status-sold { color: #6b655a; }
        .inv-status-sold i { background: #b3aa9c; }
        .inv-status-draft { color: var(--muted); }
        .inv-status-draft i { background: #c9c2b4; }

        .inv-add-card {
          display: grid; place-items: center; align-content: center; gap: 8px; text-align: center;
          border: 1.5px dashed var(--gold-soft); border-radius: 18px; background: #f7f1e3;
          padding: 28px 18px; color: var(--navy); text-decoration: none; min-height: 220px;
        }
        .inv-add-card:hover { border-color: var(--gold); background: #f3ead9; }
        .inv-add-plus {
          display: grid; place-items: center; width: 52px; height: 52px; border-radius: 50%;
          background: #fff; color: var(--gold); box-shadow: 0 8px 20px rgba(32,62,100,.10);
        }
        .inv-add-card strong { font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 22px; }
        .inv-add-card small { color: var(--muted); font-size: 12.5px; }

        .inv-empty {
          display: grid; justify-items: center; gap: 8px; text-align: center;
          background: #fff; border: 1px solid var(--line); border-radius: 18px; padding: 44px 24px;
        }
        .inv-empty h3 { margin: 0; font-family: "Fraunces", Georgia, serif; font-weight: 500; font-size: 24px; color: var(--navy); }
        .inv-empty p { margin: 0 0 8px; color: var(--muted); font-size: 13.5px; }

        .inv-totalbar {
          display: flex; align-items: center; gap: 22px; flex-wrap: wrap;
          background: var(--surface-2); border-radius: 20px; padding: 18px 24px;
        }
        .inv-total-label { margin: 0; color: var(--gold); font-size: 11px; font-weight: 800; letter-spacing: .22em; text-transform: uppercase; }
        .inv-total-value {
          margin: 2px 0 0; font-family: "Fraunces", Georgia, serif; font-weight: 500;
          font-size: clamp(34px, 4vw, 46px); line-height: 1.05; color: var(--navy);
          font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
        }
        .inv-total-note { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
        .inv-counts { margin: 0; color: var(--muted); font-size: 13px; flex: 1; }
        .inv-total-actions { display: flex; gap: 10px; margin-left: auto; }
        .inv-btn {
          display: inline-flex; align-items: center; gap: 6px;
          border: 1px solid var(--line); background: #fff; color: var(--navy);
          border-radius: 999px; padding: 8px 18px; font: inherit; font-size: 13px;
          font-weight: 700; cursor: pointer; text-decoration: none;
        }
        .inv-btn:hover:not(:disabled) { border-color: var(--gold-soft); }
        .inv-btn:disabled { opacity: .45; cursor: default; }
        .inv-btn-navy { background: var(--navy); border-color: var(--navy); color: #fff; }
        .inv-btn-navy:hover { background: #18304f; }

        @media (max-width: 1080px) {
          .inv-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .inv-hero { grid-column: span 2; grid-row: auto; min-height: 480px; }
        }
        @media (max-width: 720px) {
          .inv-wrap { padding: 18px 16px; border-radius: 22px; gap: 16px; }
          .inv-search { max-width: none; flex-basis: 100%; }
          .inv-grid { grid-template-columns: minmax(0, 1fr); gap: 14px; }
          .inv-hero { grid-column: auto; min-height: 440px; }
          .inv-cartel { flex-direction: column; align-items: flex-start; gap: 8px; }
          .inv-card { grid-template-columns: 84px minmax(0, 1fr); grid-template-rows: none; }
          .inv-card-art { aspect-ratio: auto; height: 100%; min-height: 104px; }
          .inv-card h3 { font-size: 17px; }
          .inv-add-card { min-height: 0; padding: 20px 16px; }
          .inv-totalbar { gap: 12px; padding: 16px 18px; }
          .inv-counts { flex-basis: 100%; order: 3; }
          .inv-total-actions { margin-left: auto; }
        }
      `}</style>
    </div>
  );
}
