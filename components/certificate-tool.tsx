"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import BrandLogo from "@/components/brand-logo";
import { convert, formatCurrency, formatRateDate } from "@/lib/currency";
import { archiveToolDocument, deleteToolArchive } from "@/lib/tool-archive";
import { uploadFileToR2 } from "@/lib/direct-upload";
import { useExchangeRates, type RatesState } from "@/lib/use-exchange-rates";
import styles from "./tools.module.css";
import "./certificate-tool.css";

export type CertificateArtwork = {
  id: string;
  title: string;
  medium: string;
  dimensions: string;
  year: string;
  artist: string;
  imageUrl: string | null;
};

// ---------------------------------------------------------------------------
// Certificate Studio — redesigned on the Atelier editor's visual language
// (charcoal panels, off-white text, restrained black accent, Manrope; see
// components/certificate-tool.css, scoped under .certificate-scope like
// .atelier-scope). Same certificate data as before — artwork, artist, dimensions, date, signature — only the chrome
// around it changed.
//
// Saving is twofold, like Atelier designs:
//   1. the database, via /api/saved-work (kind "certificate") — the
//      issued list on this page, open / reprint / revoke;
//   2. the R2 archive, via /api/tool-archives — a JSON copy at
//      certificates/<userId>/<id>.json in the « sanaa » bucket, the same
//      mechanism as Atelier designs at atelier/projects/<userId>/<id>.json.
//      (The Python function api/index.py renders exports; it never
//      persists anything — the archive lives in the Next.js route, as
//      Atelier's own save does.)
// Export is a real one-page PDF from that same Python function
// (POST /api/atelier/export/certificate); the browser print dialog
// stays available as before. All errors are shown inline, never in a
// browser alert dialog.
// ---------------------------------------------------------------------------

type TemplateId =
  | "classic"
  | "minimal"
  | "gallery"
  | "heritage"
  | "modern"
  | "noir"
  | "deco"
  | "monogram"
  | "ledger"
  | "ribbon";
type PaperSize = "A4" | "Letter";
type Orientation = "portrait" | "landscape";
type BorderStyle = "none" | "single" | "double" | "black";

type CertificateConfig = {
  artworkId: string;
  title: string;
  artist: string;
  year: string;
  medium: string;
  dimensions: string;
  imageUrl: string | null;
  editionNumber: string;
  editionSize: string;
  // Sale price in US dollars (optional, typed by the artist): shown on the
  // certificate in USD and converted into the buyer's currencies. Empty
  // means no price is printed.
  priceUsd: string;
  issueDate: string; // yyyy-mm-dd
  place: string;
  signatureName: string;
  signatureText: string;
  certificateId: string;
  template: TemplateId;
  paperSize: PaperSize;
  orientation: Orientation;
  border: BorderStyle;
  blackAccent: boolean;
  showImage: boolean;
  verificationNote: string;
};

type SavedCertificate = {
  id: string;
  title: string;
  data: Record<string, unknown>;
  artworkId: string | null;
  createdAt: string;
  updatedAt: string;
};

// Ten original certificate designs, drawn for artworks — no copies of
// existing certificate layouts. Each one is a distinct composition:
// alignment, paper tone, rule, ornament and detail layout differ.
type TemplateMeta = {
  id: TemplateId;
  name: string;
  blurb: string;
  align: "center" | "left";
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  ornament: "none" | "corners" | "topbar" | "band" | "diamonds" | "watermark" | "ruled" | "seal";
  details: "stack" | "grid";
  kickerSpacing: string;
  titleSize: number;
};

const TEMPLATES: TemplateMeta[] = [
  { id: "classic", name: "Classic Gold", blurb: "Ivory paper, gold rules, centred and formal: the classic certificate, dressed for a gallery wall.", align: "center", bg: "#fbf7ee", ink: "#231f18", muted: "#8a7a55", accent: "#b08d3e", ornament: "none", details: "stack", kickerSpacing: "0.24em", titleSize: 30 },
  { id: "minimal", name: "Minimal Ivory", blurb: "Quiet luxury: wide margins, small type, one gold hairline.", align: "left", bg: "#fdfbf6", ink: "#1f1d1a", muted: "#8a8172", accent: "#b08d3e", ornament: "none", details: "stack", kickerSpacing: "0.2em", titleSize: 26 },
  { id: "gallery", name: "Gallery Ivory", blurb: "The work leads: large image, generous title, gallery label details on ivory.", align: "center", bg: "#fbf9f4", ink: "#1c1a17", muted: "#7a7264", accent: "#b08d3e", ornament: "none", details: "stack", kickerSpacing: "0.24em", titleSize: 30 },
  { id: "heritage", name: "Heritage Gold", blurb: "Warm champagne paper, gold corner flourishes and a wax seal.", align: "center", bg: "#f7efdc", ink: "#2b2416", muted: "#7a6a45", accent: "#b08d3e", ornament: "corners", details: "stack", kickerSpacing: "0.3em", titleSize: 30 },
  { id: "modern", name: "Modern Graphite", blurb: "Left aligned, black top bar, gold details in two columns: graphite and gold.", align: "left", bg: "#f6f3ec", ink: "#111111", muted: "#5c5648", accent: "#b08d3e", ornament: "topbar", details: "grid", kickerSpacing: "0.22em", titleSize: 32 },
  { id: "noir", name: "Atelier Noir", blurb: "Charcoal sheet, ivory type, gold rules: the certificate as a dark gallery wall.", align: "center", bg: "#141210", ink: "#f5f2eb", muted: "#c9b896", accent: "#c9a227", ornament: "none", details: "stack", kickerSpacing: "0.32em", titleSize: 30 },
  { id: "deco", name: "Deco Gold", blurb: "Gold diamonds, wide letterspacing, double gold rule: geometry, not clutter.", align: "center", bg: "#fbf6ea", ink: "#221d12", muted: "#8a7a55", accent: "#b08d3e", ornament: "diamonds", details: "stack", kickerSpacing: "0.34em", titleSize: 30 },
  { id: "monogram", name: "Monogram", blurb: "The artist's initial as a pale watermark behind the title, gold hairline frame.", align: "center", bg: "#fbf9f2", ink: "#1f1c16", muted: "#7a7264", accent: "#b08d3e", ornament: "watermark", details: "stack", kickerSpacing: "0.24em", titleSize: 30 },
  { id: "ledger", name: "Ledger", blurb: "An archival ledger on cream paper: ruled lines, typewriter details, an ORIGINAL stamp.", align: "left", bg: "#f8f5ec", ink: "#2a261d", muted: "#6b6558", accent: "#b08d3e", ornament: "ruled", details: "stack", kickerSpacing: "0.12em", titleSize: 26 },
  { id: "ribbon", name: "Ribbon Royal", blurb: "A gold band across the top and a seal: the certificate as an award.", align: "center", bg: "#fdfaf3", ink: "#1e1a14", muted: "#7a7264", accent: "#b08d3e", ornament: "band", details: "stack", kickerSpacing: "0.24em", titleSize: 30 },
];

const TEMPLATE_IDS = TEMPLATES.map((item) => item.id) as TemplateId[];
const BLACK = "#111111";
const INK = "#1a1a1a";
const SERIF = '"Fraunces", Georgia, serif';
const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

const DEFAULT_VERIFICATION_NOTE =
  "This certificate accompanies the original work described above. Verify it online: scan the QR code, or enter the certificate ID on the Lakisa certificate verification page.";

// The note printed on certificates issued before the online
// verification service existed. configFromSaved replaces it with the
// new default (the QR code now points to the verification page); a
// custom note written by the artist is kept as-is.
const LEGACY_VERIFICATION_NOTE =
  "This certificate accompanies the original work described above. To check it, compare the certificate ID printed here with the artist's own records, or scan the QR code, which carries the certificate ID, the work's title and the artist's name.";

// The verification URL a QR code points to. The origin comes from the
// browser (window.location.origin), so the same code works on every
// deployment; the ID is upper-cased and encoded, matching the lookup.
function verificationUrl(cfg: CertificateConfig, origin: string): string {
  return `${origin.replace(/\/$/, "")}/verify?id=${encodeURIComponent(cfg.certificateId.trim().toUpperCase())}`;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function generateCertificateId(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 4; i += 1) suffix += chars[Math.floor(Math.random() * chars.length)];
  return `LAKISA-${new Date().getFullYear()}-${suffix}`;
}

function formatIssueDate(iso: string): string {
  const parsed = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

// Default place of issue: the user's own location, detected after mount
// via browser geolocation + reverse-geocoding. Until detection succeeds
// (or if it is denied or unavailable) the field stays empty with a
// neutral placeholder, never a hard-coded city; the artist can always
// type the place by hand.
const FALLBACK_PLACE = "";

function configForArtwork(artwork: CertificateArtwork, artistName: string): CertificateConfig {
  return {
    artworkId: artwork.id,
    title: artwork.title,
    artist: artwork.artist || artistName,
    year: artwork.year,
    medium: artwork.medium,
    dimensions: artwork.dimensions,
    imageUrl: artwork.imageUrl,
    editionNumber: "1",
    editionSize: "1",
    priceUsd: "",
    issueDate: todayIso(),
    place: FALLBACK_PLACE,
    signatureName: artwork.artist || artistName,
    signatureText: "",
    certificateId: generateCertificateId(),
    template: "classic",
    paperSize: "A4",
    orientation: "portrait",
    border: "double",
    blackAccent: true,
    showImage: true,
    verificationNote: DEFAULT_VERIFICATION_NOTE,
  };
}

// A blank certificate, fillable by hand: used when there are no
// artworks at all, and when the artist picks "No artwork" in the
// picker. Same defaults as a fresh artwork certificate, only the
// artwork fields start empty.
function configForBlank(artistName: string): CertificateConfig {
  return {
    artworkId: "",
    title: "",
    artist: artistName,
    year: "",
    medium: "",
    dimensions: "",
    imageUrl: null,
    editionNumber: "1",
    editionSize: "1",
    priceUsd: "",
    issueDate: todayIso(),
    place: FALLBACK_PLACE,
    signatureName: artistName,
    signatureText: "",
    certificateId: generateCertificateId(),
    template: "classic",
    paperSize: "A4",
    orientation: "portrait",
    border: "double",
    blackAccent: true,
    showImage: true,
    verificationNote: DEFAULT_VERIFICATION_NOTE,
  };
}

function configFromSaved(data: Record<string, unknown>, fallback: CertificateConfig): CertificateConfig {
  const merged = { ...fallback, ...(data as Partial<CertificateConfig>) };
  // Guard the enums against stale / hand-edited rows.
  if (!TEMPLATE_IDS.includes(merged.template)) merged.template = "classic";
  if (!["A4", "Letter"].includes(merged.paperSize)) merged.paperSize = "A4";
  if (!["portrait", "landscape"].includes(merged.orientation)) merged.orientation = "portrait";
  if (!["none", "single", "double", "black"].includes(merged.border)) merged.border = "double";
  if (typeof merged.priceUsd !== "string") merged.priceUsd = "";
  // Certificates issued before the online verification service carry
  // the old note. The QR code now points to the verification page, so
  // the old note is wrong, so replace it with the new default, unless
  // the artist wrote their own note (a custom note is kept as-is).
  if (
    typeof merged.verificationNote !== "string" ||
    merged.verificationNote.trim() === "" ||
    merged.verificationNote === LEGACY_VERIFICATION_NOTE
  ) {
    merged.verificationNote = DEFAULT_VERIFICATION_NOTE;
  }
  return merged;
}

function editionLabel(cfg: CertificateConfig): string {
  const n = cfg.editionNumber.trim() || "1";
  const size = cfg.editionSize.trim() || "1";
  return size === "1" ? `${n} / 1: unique work` : `No. ${n} of ${size}`;
}

function paperRatioOf(cfg: CertificateConfig): number {
  const isLandscape = cfg.orientation === "landscape";
  return cfg.paperSize === "A4" ? (isLandscape ? 297 / 210 : 210 / 297) : isLandscape ? 11 / 8.5 : 8.5 / 11;
}

// The certificate sheet itself, shared by the live preview and the
// template thumbnails: one implementation, so a thumbnail shows exactly
// what the full preview (and the PDF) shows in that template — real
// paper, colours, frame, ornaments, seal, image and typography, with
// the current certificate data. In mini mode the sheet is rendered at
// a fixed base width (250 container-query widths) and scaled down with
// a transform, the same technique as the live preview's fit scaler;
// the QR code is replaced by a plain placeholder square and the price
// shows in USD only, so ten thumbnails stay light and never draw ten
// QR codes. Mini sheets use the "cert-mini-sheet" class, never
// "cert-print-sheet", so they never print.
function CertificateSheet({
  cfg,
  template,
  priceNumber,
  rates,
  mini = false,
  qrRef,
  qrError = false,
  sheetRef,
  sheetScale = 1,
}: {
  cfg: CertificateConfig;
  template: TemplateMeta;
  priceNumber: number | null;
  rates: RatesState;
  mini?: boolean;
  qrRef?: React.RefObject<HTMLCanvasElement | null>;
  qrError?: boolean;
  sheetRef?: React.RefObject<HTMLDivElement | null>;
  sheetScale?: number;
}) {
  const paperRatio = paperRatioOf(cfg);
  const isLandscape = cfg.orientation === "landscape";
  const accent = cfg.blackAccent ? template.accent : template.ink;
  const frameColor = cfg.border === "black" ? (cfg.blackAccent ? BLACK : template.ink) : template.ink;
  const borderStyle =
    cfg.border === "none"
      ? `1px solid ${template.ink}22`
      : cfg.border === "single"
        ? `1px solid ${frameColor}`
        : cfg.border === "double"
          ? `4px double ${frameColor}`
          : `1px solid ${frameColor}`;
  const sheetStyle: React.CSSProperties = {
    maxWidth: isLandscape ? 960 : 720,
    width: "100%",
    margin: "0 auto",
    padding: "clamp(22px, 5vw, 52px) clamp(20px, 6vw, 56px)",
    border: borderStyle,
    background: template.bg,
    color: template.ink,
    textAlign: template.align,
    aspectRatio: `${paperRatio}`,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    position: "relative",
  };
  const watermarkInitial = (cfg.artist.trim() || "A").charAt(0).toUpperCase();
  return (
    <div
      className={mini ? "cert-mini-sheet" : "cert-print-sheet"}
      ref={sheetRef}
      style={
        mini
          ? {
              ...sheetStyle,
              width: "250cqw",
              maxWidth: "none",
              margin: 0,
              paddingTop: template.ornament === "band" ? 84 : sheetStyle.paddingTop,
              transform: "scale(0.4)",
              transformOrigin: "top left",
            }
          : {
              ...sheetStyle,
              paddingTop: template.ornament === "band" ? 84 : sheetStyle.paddingTop,
              transform: sheetScale === 1 ? undefined : `scale(${sheetScale})`,
              transformOrigin: "top center",
            }
      }
    >
      {template.ornament === "band" && <div className="cert-orn-band" style={{ background: accent }} />}
      {template.ornament === "corners" && (
        <>
          <span className="cert-orn-corner tl" style={{ borderColor: accent }} />
          <span className="cert-orn-corner tr" style={{ borderColor: accent }} />
          <span className="cert-orn-corner bl" style={{ borderColor: accent }} />
          <span className="cert-orn-corner br" style={{ borderColor: accent }} />
        </>
      )}
      {template.ornament === "watermark" && (
        <span className="cert-orn-watermark" style={{ color: template.ink }}>
          {watermarkInitial}
        </span>
      )}
      {template.ornament === "topbar" && <div className="cert-orn-topbar" style={{ background: template.ink }} />}
      {template.ornament === "diamonds" && (
        <div className="cert-orn-diamonds">
          {[0, 1, 2].map((i) => (
            <span key={i} style={{ background: accent }} />
          ))}
        </div>
      )}

      <p
        className="cert-kicker"
        style={{ color: template.ornament === "band" ? "#fdfdfc" : accent, letterSpacing: template.kickerSpacing }}
      >
        CERTIFICATE OF AUTHENTICITY
      </p>

      {template.id === "gallery" && cfg.showImage && cfg.imageUrl && (
        <img src={cfg.imageUrl} alt={cfg.title} className="cert-img-large" />
      )}

      <h2
        className="cert-title"
        style={{ fontSize: template.titleSize, fontFamily: template.id === "ledger" ? MONO : SERIF }}
      >
        {cfg.title || "Untitled"}
      </h2>
      <p className="cert-artist" style={{ color: template.muted }}>
        {cfg.artist}
      </p>

      {template.id !== "gallery" && cfg.showImage && cfg.imageUrl && (
        <img src={cfg.imageUrl} alt={cfg.title} className="cert-img" />
      )}

      <dl
        className={`cert-details ${template.details === "grid" ? "cert-details-grid" : ""} ${template.ornament === "ruled" ? "cert-details-ruled" : ""}`}
        style={template.id === "minimal" ? { borderTop: `1px solid ${accent}` } : undefined}
      >
        <div>
          <dt style={{ color: template.muted }}>Medium</dt>
          <dd style={{ fontFamily: template.id === "ledger" ? MONO : undefined }}>{cfg.medium || "N/A"}</dd>
        </div>
        <div>
          <dt style={{ color: template.muted }}>Dimensions</dt>
          <dd style={{ fontFamily: template.id === "ledger" ? MONO : undefined }}>{cfg.dimensions || "N/A"}</dd>
        </div>
        <div>
          <dt style={{ color: template.muted }}>Year</dt>
          <dd style={{ fontFamily: template.id === "ledger" ? MONO : undefined }}>{cfg.year || "N/A"}</dd>
        </div>
        <div>
          <dt style={{ color: template.muted }}>Edition</dt>
          <dd style={{ fontFamily: template.id === "ledger" ? MONO : undefined }}>{editionLabel(cfg)}</dd>
        </div>
        {priceNumber !== null && (
          <div>
            <dt style={{ color: template.muted }}>Price</dt>
            <dd>
              {formatCurrency(priceNumber, "USD")}
              {!mini && rates.status === "ready" && (
                <>
                  {" "}
                  ·{" "}
                  {(["EUR", "GBP", "CHF", "UGX"] as const)
                    .map((code) => {
                      const value = convert(priceNumber, "USD", code, rates.rates);
                      return value === null ? null : formatCurrency(value, code);
                    })
                    .filter((text): text is string => text !== null)
                    .join(" · ")}
                  <span style={{ color: template.muted, fontWeight: 400 }}>
                    {" "}
                    (ECB reference rates of {formatRateDate(rates.date)}
                    {rates.stale ? ", last rates available" : ""})
                  </span>
                </>
              )}
              {!mini && rates.status === "unavailable" && (
                <span style={{ color: template.muted, fontWeight: 400 }}> (exchange rates unavailable)</span>
              )}
            </dd>
          </div>
        )}
        <div>
          <dt style={{ color: template.muted }}>Certificate ID</dt>
          <dd style={{ fontFamily: template.id === "ledger" ? MONO : undefined }}>{cfg.certificateId}</dd>
        </div>
      </dl>

      <p className="cert-statement">
        This document certifies that the work described above is an original work by {cfg.artist}, issued{" "}
        {cfg.place.trim() ? <>in {cfg.place} on </> : <>on </>}
        {formatIssueDate(cfg.issueDate)}.
      </p>

      <div className="cert-foot">
        <div className="cert-sign">
          <div className="cert-sign-col">
            {cfg.signatureText ? (
              <span className="cert-sig-script">{cfg.signatureText}</span>
            ) : (
              <span className="cert-sig-blank" />
            )}
            <span className="cert-sig-line" style={{ background: template.ink }} />
            <p style={{ color: template.muted }}>{cfg.signatureName}, Artist</p>
          </div>
          <div className="cert-sign-col">
            <span className="cert-sig-blank" />
            <span className="cert-sig-line" style={{ background: template.ink }} />
            <p style={{ color: template.muted }}>
              {cfg.place.trim() ? `${cfg.place}, ` : ""}
              {formatIssueDate(cfg.issueDate)}
            </p>
          </div>
          {template.ornament === "ruled" && (
            <div className="cert-stamp" style={{ borderColor: template.ink, color: template.ink }}>
              ORIGINAL
            </div>
          )}
        </div>

        <div className="cert-verify-row">
          {template.id === "heritage" && (
            <div className="cert-seal" style={{ background: accent }}>
              {watermarkInitial}
            </div>
          )}
          <p style={{ color: template.muted }}>
            {cfg.verificationNote}
            <br />
            <strong style={{ color: template.ink }}>Certificate ID: {cfg.certificateId}</strong>
          </p>
          <div className="cert-qr">
            {mini ? (
              <>
                <span className="cert-qr-mini" style={{ borderColor: `${template.ink}55` }} />
                <p style={{ color: template.muted }}>Scan to verify</p>
              </>
            ) : qrError ? (
              <p className="cert-qr-fallback">QR unavailable, verify with the certificate ID above.</p>
            ) : (
              <>
                <canvas ref={qrRef} width={132} height={132} aria-label={`QR code for certificate ${cfg.certificateId}`} />
                <p style={{ color: template.muted }}>Scan to verify</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// A template card's thumbnail: the real certificate, rendered live in
// that template with the current certificate data, scaled to fit the
// card. The wrapper is a container (inline-size) so the sheet can be
// sized in cqw units: rendered 250cqw wide and scaled 0.4, it fills
// the card exactly; the wrapper's aspect ratio matches the sheet, so
// its height is the scaled sheet height. Hidden from screen readers:
// the card button already carries the template name and blurb.
function TemplateThumb({
  cfg,
  item,
  priceNumber,
  rates,
}: {
  cfg: CertificateConfig;
  item: TemplateMeta;
  priceNumber: number | null;
  rates: RatesState;
}) {
  return (
    <span className="cert-tpl-mini" style={{ aspectRatio: `${paperRatioOf(cfg)}` }} aria-hidden="true">
      <CertificateSheet cfg={cfg} template={item} priceNumber={priceNumber} rates={rates} mini />
    </span>
  );
}

export default function CertificateTool({
  artistName,
  artworks,
}: {
  artistName: string;
  artworks: CertificateArtwork[];
}) {
  const firstArtwork = artworks[0];
  // The picker list lives in state: a work added from this form (image
  // upload + basic details, saved straight into the central library
  // catalogue) joins the list immediately and is selected, without a
  // page reload.
  const [artworkList, setArtworkList] = useState<CertificateArtwork[]>(artworks);
  // The fresh certificate starts with an empty ID: minting a random ID
  // during render would give the server and the client different IDs
  // (Math.random in generateCertificateId), and React would throw a
  // hydration error (minified error 418) on this page. The real ID is
  // minted once, after mount, in the effect below.
  const [cfg, setCfg] = useState<CertificateConfig | null>(() => {
    const base = firstArtwork ? configForArtwork(firstArtwork, artistName) : configForBlank(artistName);
    return { ...base, certificateId: "" };
  });
  useEffect(() => {
    setCfg((prev) => (prev && prev.certificateId === "" ? { ...prev, certificateId: generateCertificateId() } : prev));
  }, []);
  const [saved, setSaved] = useState<SavedCertificate[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [issueMsg, setIssueMsg] = useState<string | null>(null);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // R2 archive state: which issued ids also have a JSON copy in the
  // user's bucket (certificates/<userId>/<id>.json). null = unknown
  // (archive not configured or not yet checked).
  const [archivedIds, setArchivedIds] = useState<Set<string> | null>(null);
  const [archiveNote, setArchiveNote] = useState<string | null>(null);
  const qrRef = useRef<HTMLCanvasElement | null>(null);
  const [qrError, setQrError] = useState(false);
  // Site origin for the verification URL the QR code points to. Set
  // after mount (window is not available during server rendering); the
  // QR is drawn once it is known, via the payload below.
  const [verifyOrigin, setVerifyOrigin] = useState("");
  useEffect(() => {
    setVerifyOrigin(window.location.origin);
  }, []);
  // Detected place of issue ("City, Country") from the browser location.
  // Refs, not state: the value is only read when a fresh certificate is
  // built or when detection completes, and the cfg update re-renders.
  const detectedPlaceRef = useRef<string | null>(null);
  // True once the place no longer holds the fresh default: the artist
  // typed a place by hand, or a saved certificate was loaded. Detection
  // never overwrites a locked place.
  const placeLockedRef = useRef(false);
  // True while the place field shows the auto-detected location (drives
  // the hint under the field; cleared as soon as the artist edits it).
  const [placeDetected, setPlaceDetected] = useState(false);
  // Add-an-artwork mini form (CHOOSE section): upload the image and the
  // basic details straight from the certificate form. The work is saved
  // into the central library catalogue (POST /api/library, the same
  // route the library page uses, deduplicated by image URL), then
  // selected here at once.
  const [addOpen, setAddOpen] = useState(false);
  const [addFile, setAddFile] = useState<File | null>(null);
  const [addTitle, setAddTitle] = useState("");
  const [addYear, setAddYear] = useState(String(new Date().getFullYear()));
  const [addMedium, setAddMedium] = useState("");
  const [addDimensions, setAddDimensions] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addProgress, setAddProgress] = useState<number | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const addFileRef = useRef<HTMLInputElement | null>(null);

  // Default place of issue from the artist's actual location: after
  // mount, ask the browser for the position (one permission prompt),
  // reverse-geocode it to "City, Country" via OpenStreetMap Nominatim,
  // and fill the place field with it, only while the field still holds
  // the fresh default. Denial, timeout or any failure leaves the field
  // empty for the artist to fill in by hand. The form stays usable
  // from the first render; the place updates in place if detection
  // succeeds.
  useEffect(() => {
    if (!("geolocation" in navigator)) return;
    let cancelled = false;
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const { latitude, longitude } = position.coords;
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), 8000);
          const res = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}&zoom=10`,
            { signal: controller.signal, headers: { Accept: "application/json" } },
          );
          window.clearTimeout(timer);
          if (!res.ok || cancelled || placeLockedRef.current) return;
          const json = (await res.json()) as { address?: Record<string, string> };
          const address = json?.address ?? {};
          const city =
            address.city || address.town || address.village || address.municipality || address.county || "";
          const country = address.country || "";
          const detected = [city, country].filter(Boolean).join(", ");
          if (!detected || cancelled) return;
          detectedPlaceRef.current = detected;
          setCfg((prev) => {
            if (!prev) return prev;
            if (prev.place !== FALLBACK_PLACE && prev.place.trim() !== "") return prev;
            return { ...prev, place: detected };
          });
          setPlaceDetected(true);
        } catch {
          // Reverse-geocoding failed: leave the place empty.
        }
      },
      () => {
        // Geolocation denied, unavailable or timed out: leave empty.
      },
      { timeout: 10000, maximumAge: 600000 },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  // Sheet fit: the live preview is scaled so the whole certificate
  // fits the viewport height inside the sticky workspace — see the
  // effect below.
  const workspaceRef = useRef<HTMLElement | null>(null);
  const hintRef = useRef<HTMLParagraphElement | null>(null);
  const scalerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [sheetScale, setSheetScale] = useState(1);
  const [sheetHeight, setSheetHeight] = useState(0);
  const rates = useExchangeRates();

  // The sale price as a whole number of US dollars, or null when the field
  // is empty or not a number — then no price is printed at all.
  const priceNumber = useMemo(() => {
    if (!cfg) return null;
    const parsed = Number(cfg.priceUsd);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
  }, [cfg?.priceUsd]);

  const selectedArtwork = useMemo(
    () =>
      cfg?.artworkId
        ? (artworkList.find((artwork) => artwork.id === cfg.artworkId) ?? firstArtwork)
        : undefined,
    [artworkList, cfg?.artworkId, firstArtwork],
  );

  // Load issued certificates + which of them are archived in R2.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/saved-work?kind=certificate");
        if (!res.ok) throw new Error("Could not load your issued certificates.");
        const json = (await res.json()) as { saved: SavedCertificate[] };
        if (!cancelled) setSaved(json.saved ?? []);
      } catch (error) {
        if (!cancelled) setSavedError(error instanceof Error ? error.message : "Could not load your issued certificates.");
      } finally {
        if (!cancelled) setSavedLoading(false);
      }
      try {
        const res = await fetch("/api/tool-archives?kind=certificate");
        if (res.ok) {
          const json = (await res.json()) as { ids?: string[]; configured?: boolean };
          if (!cancelled) setArchivedIds(json.configured === false ? null : new Set(json.ids ?? []));
        }
      } catch {
        if (!cancelled) setArchivedIds(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // The QR code points to the public verification page for this
  // certificate (/verify?id=…). Empty until the origin is known (after
  // mount); the QR effect below redraws once it is set.
  const payload = cfg && verifyOrigin ? verificationUrl(cfg, verifyOrigin) : "";
  useEffect(() => {
    const canvas = qrRef.current;
    if (!canvas || !payload) return;
    QRCode.toCanvas(canvas, payload, {
      width: 132,
      margin: 1,
      color: { dark: INK, light: "#ffffff" },
    }).catch(() => setQrError(true));
  }, [payload]);

  // Fit the whole sheet inside the sticky workspace on desktop: the
  // sheet is scaled to fit BOTH the available width AND the viewport
  // height (the app topbar, the sticky offset, the workspace padding,
  // the grid gap and the scaler padding all come off the height
  // first), never above 1.25x, so the live preview is fully visible
  // while the form panel scrolls with the page beside it. On short
  // screens the sheet shrinks to fit the height. Below 900 px the
  // columns stack and the sheet keeps its natural size (scale 1, no
  // wrapper height).
  useEffect(() => {
    const scaler = scalerRef.current;
    const sheet = sheetRef.current;
    const workspace = workspaceRef.current;
    if (!scaler || !sheet || !workspace) return;
    const measure = () => {
      if (!window.matchMedia("(min-width: 901px)").matches) {
        setSheetScale(1);
        setSheetHeight(0);
        return;
      }
      const naturalW = sheet.offsetWidth;
      const naturalH = sheet.offsetHeight;
      const availW = scaler.clientWidth;
      const hintH = hintRef.current ? hintRef.current.offsetHeight : 0;
      // App topbar (~65), sticky offset (16), workspace padding (18 top
      // + 18 bottom), the grid gap (14), the scaler's bottom padding
      // (24) and a bottom margin (16) all come off the viewport height.
      const availH = window.innerHeight - 180 - hintH;
      if (!naturalW || !naturalH || !availW || availH <= 0) return;
      setSheetHeight(naturalH);
      setSheetScale(Math.min(1.25, availW / naturalW, availH / naturalH));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scaler);
    observer.observe(sheet);
    observer.observe(workspace);
    // A height-only window resize changes the height budget without
    // resizing any observed box first.
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // The form is always visible, even with no artworks: cfg starts as a
  // blank certificate then, so there is nothing to wait for here.
  if (!cfg) {
    return (
      <div className="certificate-scope">
        <div className={styles.emptyBox}>
          <strong>No artworks yet.</strong>
          <p>Add a work in the editor first, a certificate needs a real piece behind it.</p>
        </div>
      </div>
    );
  }

  const set = <K extends keyof CertificateConfig>(key: K, value: CertificateConfig[K]) => {
    // A place typed by hand belongs to the artist: lock it so the
    // location detection never overwrites it.
    if (key === "place") {
      placeLockedRef.current = true;
      setPlaceDetected(false);
    }
    setCfg((prev) => (prev ? { ...prev, [key]: value } : prev));
    setIssueMsg(null);
    setIssueError(null);
  };

  const pickArtwork = (artworkId: string) => {
    if (!artworkId) {
      // "No artwork": detach from the artwork but keep what the artist
      // already typed by hand, only the image goes away with it.
      setCfg((prev) => (prev ? { ...prev, artworkId: "", imageUrl: null } : prev));
      setLoadedId(null);
      setIssueMsg(null);
      setIssueError(null);
      return;
    }
    const artwork = artworkList.find((item) => item.id === artworkId);
    if (!artwork) return;
    // A fresh certificate starts from the detected location when it is
    // already known, otherwise from the fallback; the detection fills
    // it in when it completes.
    const detected = detectedPlaceRef.current;
    placeLockedRef.current = false;
    setPlaceDetected(detected !== null);
    setCfg((prev) => {
      if (!prev) return prev;
      // A new artwork starts a fresh certificate: prefill from its record
      // and mint a new ID; the design choices stay as the artist set them.
      const fresh = configForArtwork(artwork, artistName);
      return { ...prev, ...fresh, ...(detected ? { place: detected } : {}), template: prev.template, paperSize: prev.paperSize, orientation: prev.orientation, border: prev.border, blackAccent: prev.blackAccent, showImage: prev.showImage, verificationNote: prev.verificationNote };
    });
    setLoadedId(null);
    setIssueMsg(null);
    setIssueError(null);
  };

  // Add a work from this form: upload the image (direct to R2 when
  // possible, server proxy fallback, same pattern as the library page),
  // save it into the central library catalogue, then select it here so
  // the certificate is built on it right away. The work is then
  // available everywhere the catalogue is read: Mes œuvres, the editor
  // picker, this list on the next visit.
  const addArtworkFromForm = async () => {
    if (addBusy) return;
    const title = addTitle.trim();
    if (!addFile) {
      setAddError("Choose the artwork image first.");
      return;
    }
    if (!title) {
      setAddError("Give the artwork a title.");
      return;
    }
    setAddBusy(true);
    setAddError(null);
    try {
      const proxyUpload = async (): Promise<string> => {
        const body = new FormData();
        body.set("file", addFile);
        const response = await fetch("/api/uploads/r2", { method: "POST", body });
        const text = await response.text();
        let result: { error?: string; url?: string } = {};
        try {
          result = text ? (JSON.parse(text) as typeof result) : {};
        } catch {
          result = {};
        }
        if (!response.ok || !result.url) throw new Error(result.error ?? "Could not upload the image.");
        return result.url;
      };
      const imageUrl = await uploadFileToR2(addFile, "image", proxyUpload, setAddProgress);
      const res = await fetch("/api/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          artist: artistName,
          year: addYear.trim(),
          medium: addMedium.trim(),
          dimensions: addDimensions.trim(),
          imageUrl,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        work?: { id: string; title: string; artist: string; year: string; medium: string; dimensions: string; imageUrl: string | null };
        error?: string;
      };
      if (!res.ok || !json.work) throw new Error(json.error ?? "Could not save this artwork to your catalogue.");
      const work: CertificateArtwork = {
        id: json.work.id,
        title: json.work.title,
        artist: json.work.artist,
        year: json.work.year,
        medium: json.work.medium,
        dimensions: json.work.dimensions,
        imageUrl: json.work.imageUrl,
      };
      setArtworkList((prev) => [work, ...prev.filter((item) => item.id !== work.id)]);
      // Select it at once, same fresh-certificate logic as pickArtwork.
      const detected = detectedPlaceRef.current;
      placeLockedRef.current = false;
      setPlaceDetected(detected !== null);
      setCfg((prev) => {
        if (!prev) return prev;
        const fresh = configForArtwork(work, artistName);
        return { ...prev, ...fresh, ...(detected ? { place: detected } : {}), template: prev.template, paperSize: prev.paperSize, orientation: prev.orientation, border: prev.border, blackAccent: prev.blackAccent, showImage: prev.showImage, verificationNote: prev.verificationNote };
      });
      setLoadedId(null);
      setIssueMsg(`“${work.title}” added to your catalogue and selected for this certificate.`);
      setIssueError(null);
      setAddFile(null);
      setAddTitle("");
      setAddMedium("");
      setAddDimensions("");
      if (addFileRef.current) addFileRef.current.value = "";
      setAddOpen(false);
    } catch (error) {
      setAddError(error instanceof Error ? error.message : "Could not add this artwork.");
    } finally {
      setAddBusy(false);
      setAddProgress(null);
    }
  };

  const newCertificate = () => {
    const base = selectedArtwork ? configForArtwork(selectedArtwork, artistName) : configForBlank(artistName);
    // A fresh certificate starts from the detected location when it is
    // already known, otherwise from the fallback.
    const detected = detectedPlaceRef.current;
    placeLockedRef.current = false;
    setPlaceDetected(detected !== null);
    setCfg(detected ? { ...base, place: detected } : base);
    setLoadedId(null);
    setIssueMsg(null);
    setIssueError(null);
  };

  const issueCertificate = async (asNew: boolean) => {
    setSaving(true);
    setIssueMsg(null);
    setIssueError(null);
    setArchiveNote(null);
    try {
      let row: SavedCertificate;
      if (asNew || !loadedId) {
        const res = await fetch("/api/saved-work", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "certificate",
            title: `${cfg.title}: ${cfg.certificateId}`,
            data: cfg,
            artworkId: cfg.artworkId || undefined,
          }),
        });
        if (!res.ok) throw new Error("Could not issue the certificate. Sign in and try again.");
        const json = (await res.json()) as { saved: SavedCertificate };
        row = json.saved;
        setSaved((prev) => [row, ...prev]);
        setLoadedId(row.id);
      } else {
        const res = await fetch("/api/saved-work", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: loadedId, title: `${cfg.title}: ${cfg.certificateId}`, data: cfg }),
        });
        if (!res.ok) throw new Error("Could not update the saved certificate.");
        const json = (await res.json()) as { saved: SavedCertificate };
        row = json.saved;
        setSaved((prev) => prev.map((item) => (item.id === loadedId ? row : item)));
      }
      // Second half of the save: the R2 archive copy, same mechanism as
      // Atelier designs. Best-effort — the database save above already
      // succeeded, so an archive failure only adds an inline note.
      const archived = await archiveToolDocument("certificate", row.id, { ...cfg, title: cfg.title });
      if (archived.archived) {
        setArchivedIds((prev) => new Set([...(prev ?? []), row.id]));
        setArchiveNote("Archived in your account (R2).");
      } else {
        setArchiveNote(
          archived.reason === "archive-unavailable"
            ? "Saved in your account. The file archive is not configured, so no R2 copy was made."
            : "Saved in your account. The file archive copy could not be made, try again later.",
        );
      }
      setIssueMsg(
        asNew || !loadedId
          ? `Issued as ${cfg.certificateId}. It is now in your issued list below, download the PDF or print it.`
          : `Saved changes to ${cfg.certificateId}.`,
      );
    } catch (error) {
      setIssueError(error instanceof Error ? error.message : "Could not save the certificate.");
    } finally {
      setSaving(false);
    }
  };

  const loadSaved = (row: SavedCertificate) => {
    const found = row.artworkId ? artworkList.find((item) => item.id === row.artworkId) : undefined;
    const fallback = found
      ? configForArtwork(found, artistName)
      : (cfg ?? configForBlank(artistName));
    // A saved certificate keeps the place it was issued with: lock it
    // so the location detection never overwrites it.
    placeLockedRef.current = true;
    setPlaceDetected(false);
    setCfg(configFromSaved(row.data, fallback));
    setLoadedId(row.id);
    setIssueMsg(null);
    setIssueError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const reprintSaved = (row: SavedCertificate) => {
    loadSaved(row);
    window.setTimeout(() => window.print(), 350);
  };

  const revokeSaved = async (row: SavedCertificate) => {
    setDeletingId(row.id);
    try {
      const res = await fetch(`/api/saved-work?id=${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not revoke the certificate.");
      // Remove the R2 archive copy too, so nothing lingers.
      await deleteToolArchive("certificate", row.id);
      setArchivedIds((prev) => {
        if (!prev) return prev;
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      setSaved((prev) => prev.filter((item) => item.id !== row.id));
      if (loadedId === row.id) {
        setLoadedId(null);
        newCertificate();
      }
      setConfirmDeleteId(null);
      setIssueMsg(`Revoked ${row.title}. It no longer appears in your issued list, tell anyone holding a printed copy directly, as paper already handed out cannot be recalled from here.`);
    } catch (error) {
      setIssueError(error instanceof Error ? error.message : "Could not revoke the certificate.");
    } finally {
      setDeletingId(null);
    }
  };

  const downloadPdf = async () => {
    setExportingPdf(true);
    setIssueMsg(null);
    setIssueError(null);
    try {
      // The PDF is rendered server-side (Python); the verification URL
      // travels with the config so the printed QR code points to the
      // same public verification page as the on-screen QR. It is not
      // part of the saved config, only of this export request.
      const res = await fetch("/api/atelier/export/certificate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...cfg,
          ...(verifyOrigin ? { verifyUrl: verificationUrl(cfg, verifyOrigin) } : {}),
        }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(json?.detail ?? "Could not create the PDF. Sign in and try again.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${cfg.certificateId}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setIssueMsg(`PDF downloaded as ${cfg.certificateId}.pdf, one page, in the template and paper size shown above.`);
    } catch (error) {
      setIssueError(error instanceof Error ? error.message : "Could not create the PDF.");
    } finally {
      setExportingPdf(false);
    }
  };

  // -- Preview styling: per-template paper, ink and ornament ---------------
  // The sheet itself (paper, frame, ornaments) lives in CertificateSheet
  // below, shared with the template thumbnails.
  const template = TEMPLATES.find((item) => item.id === cfg.template) ?? TEMPLATES[0];


  const printCss = `
@media print {
  @page { size: ${cfg.paperSize} ${cfg.orientation}; margin: 0; }
  body * { visibility: hidden !important; }
  .cert-print-sheet, .cert-print-sheet * { visibility: visible !important; }
  .cert-print-sheet {
    position: absolute !important; left: 0; top: 0; width: 100% !important;
    max-width: none !important; aspect-ratio: auto !important; margin: 0 !important;
    min-height: 100%; box-shadow: none !important; transform: none !important;
  }
  /* The screen-only fit (sticky workspace, scaled sheet) must not
     constrain the printed page. */
  .cert-layout { height: auto !important; min-height: 0 !important; }
  .cert-panel { overflow: visible !important; }
  .cert-workspace { overflow: visible !important; }
  .cert-sheet-scaler { height: auto !important; overflow: visible !important; }
}
`;

  return (
    <div className="certificate-scope">
      {/* Print stylesheet: only the certificate sheet prints, on one page. */}
      <style>{printCss}</style>

      {/* -- Topbar (Atelier language: brand, title, save status, actions) -- */}
      <header className="cert-topbar">
        <span className="cert-brand">
          <BrandLogo variant="icon" height={36} />
          LAKISA
        </span>
        <span className="cert-top-divider" />
        <div className="cert-title-wrap">
          <strong>Certificate Studio</strong>
          <span>
            {cfg.certificateId} · {template.name} · {cfg.paperSize} {cfg.orientation}
            {loadedId ? " · editing a saved certificate" : ""}
          </span>
        </div>
        <div className="cert-top-actions">
          <button type="button" className="cert-button-save" onClick={() => issueCertificate(false)} disabled={saving}>
            {saving ? "Saving…" : loadedId ? "Update saved certificate" : "Issue certificate"}
          </button>
          {loadedId && (
            <button type="button" className="cert-button" onClick={() => issueCertificate(true)} disabled={saving}>
              Issue as new
            </button>
          )}
          <button type="button" className="cert-button" onClick={downloadPdf} disabled={exportingPdf}>
            {exportingPdf ? "Making PDF…" : "Download PDF"}
          </button>
          <button type="button" className="cert-button" onClick={() => window.print()}>
            Print
          </button>
          <button type="button" className="cert-button" onClick={newCertificate}>
            New
          </button>
        </div>
      </header>

      {issueMsg && (
        <p role="status" className="cert-msg cert-msg-ok">
          {issueMsg}
          {archiveNote ? ` ${archiveNote}` : ""}
        </p>
      )}
      {issueError && (
        <p role="alert" className="cert-msg cert-msg-error">
          {issueError}
        </p>
      )}

      <div className="cert-layout">
        {/* -- Field editor (left panel) ------------------------------------- */}
        <aside className="cert-panel">
          <div className="cert-panel-section">
            <p className="cert-eyebrow">CHOOSE</p>
            <h3>Artwork</h3>
            <label className={styles.field}>
              <span>Artwork</span>
              <select value={cfg.artworkId} onChange={(event) => pickArtwork(event.target.value)}>
                <option value="">No artwork (blank certificate)</option>
                {artworkList.map((artwork) => (
                  <option key={artwork.id} value={artwork.id}>
                    {artwork.title} ({artwork.year})
                  </option>
                ))}
              </select>
            </label>
            {!addOpen ? (
              <button type="button" className="cert-button cert-add-toggle" onClick={() => setAddOpen(true)}>
                + Add an artwork
              </button>
            ) : (
              <div className="cert-add-form">
                <p className="cert-hint">
                  Add a work here: its image and details go straight into your catalogue (Mes œuvres), and it is
                  selected for this certificate at once.
                </p>
                <label className={styles.field}>
                  <span>Artwork image</span>
                  <input
                    ref={addFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/avif,image/heic,image/heif"
                    onChange={(event) => setAddFile(event.target.files?.[0] ?? null)}
                  />
                </label>
                <label className={styles.field}>
                  <span>Title</span>
                  <input value={addTitle} onChange={(event) => setAddTitle(event.target.value)} placeholder="Title of the work" />
                </label>
                <div className="cert-field-row">
                  <label className={styles.field}>
                    <span>Year</span>
                    <input value={addYear} onChange={(event) => setAddYear(event.target.value)} />
                  </label>
                  <label className={styles.field}>
                    <span>Dimensions</span>
                    <input value={addDimensions} onChange={(event) => setAddDimensions(event.target.value)} placeholder="e.g. 130 × 94 cm" />
                  </label>
                </div>
                <label className={styles.field}>
                  <span>Medium</span>
                  <input value={addMedium} onChange={(event) => setAddMedium(event.target.value)} placeholder="e.g. Charcoal and acrylic on paper" />
                </label>
                {addError && (
                  <p role="alert" className="cert-msg cert-msg-error">
                    {addError}
                  </p>
                )}
                <div className="cert-add-actions">
                  <button type="button" className="cert-button-save" onClick={addArtworkFromForm} disabled={addBusy}>
                    {addBusy
                      ? addProgress !== null
                        ? `Uploading… ${Math.round(addProgress)}%`
                        : "Adding…"
                      : "Add to my catalogue"}
                  </button>
                  <button
                    type="button"
                    className="cert-button"
                    onClick={() => {
                      setAddOpen(false);
                      setAddError(null);
                    }}
                    disabled={addBusy}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="cert-panel-section">
            <p className="cert-eyebrow">DETAILS</p>
            <h3>Certificate details</h3>
            <label className={styles.field}>
              <span>Artwork title</span>
              <input value={cfg.title} onChange={(event) => set("title", event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Artist</span>
              <input value={cfg.artist} onChange={(event) => set("artist", event.target.value)} />
            </label>
            <div className="cert-field-row">
              <label className={styles.field}>
                <span>Year</span>
                <input value={cfg.year} onChange={(event) => set("year", event.target.value)} />
              </label>
              <label className={styles.field}>
                <span>Dimensions</span>
                <input value={cfg.dimensions} onChange={(event) => set("dimensions", event.target.value)} />
              </label>
            </div>
            <label className={styles.field}>
              <span>Medium</span>
              <input value={cfg.medium} onChange={(event) => set("medium", event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Artwork image URL</span>
              <input
                value={cfg.imageUrl ?? ""}
                placeholder="https://… leave empty for no image"
                onChange={(event) => set("imageUrl", event.target.value.trim() === "" ? null : event.target.value)}
              />
            </label>
            <p className="cert-hint">
              The image shown on the certificate. Picking an artwork fills this in from its record; paste any image URL here to change it, or clear it to print without an image. The same URL is sent to the PDF export.
            </p>
            <label className={styles.field}>
              <span>Sale price (USD, optional)</span>
              <input
                inputMode="decimal"
                placeholder="e.g. 1500, leave empty to print no price"
                value={cfg.priceUsd}
                onChange={(event) => set("priceUsd", event.target.value)}
              />
            </label>
            <div className="cert-field-row">
              <label className={styles.field}>
                <span>Edition number</span>
                <input inputMode="numeric" value={cfg.editionNumber} onChange={(event) => set("editionNumber", event.target.value)} />
              </label>
              <label className={styles.field}>
                <span>Edition size</span>
                <input inputMode="numeric" value={cfg.editionSize} onChange={(event) => set("editionSize", event.target.value)} />
              </label>
            </div>
            <div className="cert-field-row">
              <label className={styles.field}>
                <span>Date of issue</span>
                <input type="date" value={cfg.issueDate} onChange={(event) => set("issueDate", event.target.value)} />
              </label>
              <label className={styles.field}>
                <span>Place of issue</span>
                <input
                  value={cfg.place}
                  placeholder="City, Country (detected from your location)"
                  onChange={(event) => set("place", event.target.value)}
                />
              </label>
            </div>
            {placeDetected && (
              <p className="cert-hint">Detected from your location. Change it if the certificate is issued elsewhere.</p>
            )}
            <label className={styles.field}>
              <span>Certificate ID</span>
              <span className="cert-id-row">
                <input value={cfg.certificateId} onChange={(event) => set("certificateId", event.target.value)} />
                <button type="button" className="cert-button" onClick={() => set("certificateId", generateCertificateId())}>
                  New ID
                </button>
              </span>
            </label>
            <label className={styles.field}>
              <span>Signature: typed name as it appears above the line</span>
              <input
                value={cfg.signatureText}
                placeholder={`Type your signature, e.g. ${artistName || "John Doe"}`}
                onChange={(event) => set("signatureText", event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>Signed by (printed name under the line)</span>
              <input value={cfg.signatureName} onChange={(event) => set("signatureName", event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Verification note</span>
              <textarea
                value={cfg.verificationNote}
                rows={3}
                onChange={(event) => set("verificationNote", event.target.value)}
                className="cert-textarea"
              />
            </label>
          </div>

          <div className="cert-panel-section">
            <p className="cert-eyebrow">DESIGN</p>
            <h3>Template: 10 original designs</h3>
            <div className="cert-tpl-grid">
              {TEMPLATES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`cert-tpl ${cfg.template === item.id ? "active" : ""}`}
                  onClick={() => set("template", item.id)}
                  aria-pressed={cfg.template === item.id}
                >
                  <TemplateThumb cfg={cfg} item={item} priceNumber={priceNumber} rates={rates} />
                  <span className="cert-tpl-name">{item.name}</span>
                  <span className="cert-tpl-blurb">{item.blurb}</span>
                </button>
              ))}
            </div>
            <div className="cert-field-row">
              <label className={styles.field}>
                <span>Paper size</span>
                <select value={cfg.paperSize} onChange={(event) => set("paperSize", event.target.value as PaperSize)}>
                  <option value="A4">A4</option>
                  <option value="Letter">Letter</option>
                </select>
              </label>
              <label className={styles.field}>
                <span>Orientation</span>
                <select value={cfg.orientation} onChange={(event) => set("orientation", event.target.value as Orientation)}>
                  <option value="portrait">Portrait</option>
                  <option value="landscape">Landscape</option>
                </select>
              </label>
            </div>
            <div className="cert-field-row">
              <label className={styles.field}>
                <span>Border / frame</span>
                <select value={cfg.border} onChange={(event) => set("border", event.target.value as BorderStyle)}>
                  <option value="double">Double rule</option>
                  <option value="single">Single rule</option>
                  <option value="black">Black rule</option>
                  <option value="none">None</option>
                </select>
              </label>
              <span className={styles.field}>
                <span>Accents</span>
                <span className="cert-checks">
                  <label>
                    <input type="checkbox" checked={cfg.blackAccent} onChange={(event) => set("blackAccent", event.target.checked)} /> Gold accent
                  </label>
                  <label>
                    <input type="checkbox" checked={cfg.showImage} disabled={!cfg.imageUrl} onChange={(event) => set("showImage", event.target.checked)} /> Show artwork image
                  </label>
                </span>
              </span>
            </div>
            {!cfg.imageUrl && (
              <p className="cert-hint">This artwork has no image uploaded yet, so the certificate prints without one. Add an image in the editor to include it.</p>
            )}
          </div>
        </aside>

        {/* -- Live preview (workspace) ---------------------------------------- */}
        <section className="cert-workspace" ref={workspaceRef}>
          <p className="cert-workspace-hint" ref={hintRef}>
            Live preview: {template.name} · {cfg.paperSize} {cfg.orientation}. What you see here is what prints and what the PDF contains, on one page. Every change in the form appears here at once.
          </p>
          <div
            className="cert-sheet-scaler"
            ref={scalerRef}
            style={sheetHeight ? { height: Math.max(1, Math.round(sheetHeight * sheetScale)) } : undefined}
          >
          <CertificateSheet
            cfg={cfg}
            template={template}
            priceNumber={priceNumber}
            rates={rates}
            qrRef={qrRef}
            qrError={qrError}
            sheetRef={sheetRef}
            sheetScale={sheetScale}
          />
          </div>
        </section>
      </div>

        {/* -- How verification works (online, by ID or QR code) -------------- */}
        <div className="cert-verify-box">
          <h3>How anyone verifies this certificate</h3>
          <p>
            Every certificate is checked online, automatically: scan the QR code on the certificate, or enter the certificate ID printed on
            it at the Lakisa verification page (/verify). The service confirms whether the certificate is registered and shows the work it
            belongs to: title, artist, medium, dimensions, year and edition must match the artwork itself. An ID that is not registered
            is reported as not found. When in doubt, the holder should contact the artist directly and quote the certificate ID.
          </p>
          <p>
            Export is a real one-page PDF (“Download PDF”, rendered server-side in the template and paper size shown above) or through your
            browser (“Print” opens the print dialog, where you choose “Save as PDF”).
          </p>
        </div>

      {/* -- Issued certificates -------------------------------------------- */}
      <section className="cert-issued">
        <h3>Issued certificates</h3>
        <p className="cert-issued-sub">
          Every certificate you issue is saved in your account and in the database. Open one to edit or reprint it; revoking removes it from
          this list and from its file archive.
        </p>
        {savedLoading && <p className="cert-hint">Loading your issued certificates…</p>}
        {savedError && (
          <p role="alert" className="cert-msg cert-msg-error">
            {savedError}
          </p>
        )}
        {!savedLoading && !savedError && saved.length === 0 && (
          <div className={styles.emptyBox}>
            <strong>No certificates issued yet.</strong>
            <p>Fill in the details above and choose “Issue certificate”, it will appear here, ready to reprint.</p>
          </div>
        )}
        {saved.length > 0 && (
          <ul className="cert-issued-list">
            {saved.map((row) => {
              const data = row.data as Partial<CertificateConfig>;
              const certId = typeof data.certificateId === "string" ? data.certificateId : "";
              const issued = new Date(row.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
              const confirming = confirmDeleteId === row.id;
              const archived = archivedIds?.has(row.id) ?? false;
              return (
                <li key={row.id} className={`cert-issued-row ${loadedId === row.id ? "active" : ""}`}>
                  <div className="cert-issued-info">
                    <strong>{row.title}</strong>
                    <span>
                      Issued {issued}
                      {certId ? ` · ${certId}` : ""}
                      {archived ? " · Archived in your account" : ""}
                    </span>
                  </div>
                  <div className="cert-issued-actions">
                    <button type="button" className="cert-button" onClick={() => loadSaved(row)}>
                      View
                    </button>
                    <button type="button" className="cert-button" onClick={() => reprintSaved(row)}>
                      Reprint
                    </button>
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          className="cert-button cert-button-danger"
                          disabled={deletingId === row.id}
                          onClick={() => revokeSaved(row)}
                        >
                          {deletingId === row.id ? "Revoking…" : "Confirm revoke"}
                        </button>
                        <button type="button" className="cert-button" onClick={() => setConfirmDeleteId(null)}>
                          Keep
                        </button>
                      </>
                    ) : (
                      <button type="button" className="cert-button" onClick={() => setConfirmDeleteId(row.id)}>
                        Revoke
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
