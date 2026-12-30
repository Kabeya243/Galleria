"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { formatCurrency } from "@/lib/currency";
import { LOCALE_NAMES, useLocale, useT } from "@/lib/i18n";
import { buildPriceSuggestionPrompt, parseAiJson } from "@/lib/ai-tools-prompts";
import { callAiGenerate } from "@/lib/ai-generate-client";
import LibraryPicker, { type LibraryPickerWork } from "@/components/library-picker";
import { dimensionAreaCm2, parseDimensions } from "@/lib/ai-rules";
import {
  computePrice,
  median,
  PRICE_CURRENCIES,
  roundPrice,
  stageForYears,
  STATIC_RATES,
  suggestedHourlyUsd,
  type CareerStage,
  type EditionKind,
  type MarketKind,
  type MediumKey,
} from "@/lib/pricing";
import css from "./price-calculator.module.css";

// Price My Work v2 (design validated by Kabeya, 30 Dec 2026): the
// artwork is the hero, the price is the other hero, sliders and chips
// first, every detail still editable below. The algorithm lives in lib/pricing.ts and every
// line of it is shown. Money inputs are typed in the chosen currency and
// converted with an editable rate; the math itself runs in USD. The price
// can be copied, downloaded, saved as an estimate, or turned into a
// marketplace draft. Nothing is published from here.

const MEDIUM_LABEL_KEYS: Record<MediumKey, "mCharcoal" | "mGraphite" | "mPastel" | "mAcrylic" | "mOil" | "mMixed" | "mCollage" | "mPhotoPrint" | "mSculpture" | "mOther"> = {
  charcoal: "mCharcoal",
  graphite: "mGraphite",
  pastel: "mPastel",
  acrylic: "mAcrylic",
  oil: "mOil",
  mixed: "mMixed",
  collage: "mCollage",
  photoPrint: "mPhotoPrint",
  sculpture: "mSculpture",
  other: "mOther",
};

function mediumKeyFromText(text: string): MediumKey {
  const value = text.toLowerCase();
  if (/charcoal|fusain/.test(value)) return "charcoal";
  if (/graphite|crayon|pencil/.test(value)) return "graphite";
  if (/pastel/.test(value)) return "pastel";
  if (/acrylic|acrylique/.test(value)) return "acrylic";
  if (/\boil\b|huile/.test(value)) return "oil";
  if (/collage/.test(value)) return "collage";
  if (/photo/.test(value)) return "photoPrint";
  if (/sculpt|bronze|ceramic|céramique|wood|bois/.test(value)) return "sculpture";
  if (/mixed|mixte/.test(value)) return "mixed";
  return "other";
}

type AiPriceSuggestion = { low: number; recommended: number; high: number; justification: string };

function isValidSuggestion(value: unknown): value is AiPriceSuggestion {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.low === "number" && typeof v.recommended === "number" && typeof v.high === "number" &&
    Number.isFinite(v.low) && Number.isFinite(v.recommended) && Number.isFinite(v.high) &&
    v.low > 0 && v.low < v.recommended && v.recommended < v.high &&
    typeof v.justification === "string" && v.justification.trim().length > 0
  );
}

type SavedEstimate = { id: string; title: string; data: Record<string, unknown>; updatedAt: string };
type OwnListing = { priceUsd: number; perCm2Usd: number | null };

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

export default function PriceCalculator() {
  const t = useT();
  const { locale } = useLocale();
  const fill = (template: string, values: Record<string, string>) =>
    Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, value), template);

  // Step 1, the artwork.
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<LibraryPickerWork | null>(null);
  const [pickedNote, setPickedNote] = useState<string | null>(null);
  const [medium, setMedium] = useState<MediumKey>("charcoal");
  const [mediumLabel, setMediumLabel] = useState("");
  const [widthCm, setWidthCm] = useState(130);
  const [heightCm, setHeightCm] = useState(94);
  const [year, setYear] = useState(String(new Date().getFullYear()));

  // Step 2, time and costs. Money is typed in the chosen currency.
  const [years, setYears] = useState(5);
  const [stage, setStage] = useState<CareerStage>("emerging");
  const stageTouched = useRef(false);
  const [hours, setHours] = useState(60);
  const [currency, setCurrency] = useState("USD");
  const [rates, setRates] = useState<Record<string, number>>({ ...STATIC_RATES });
  const rate = rates[currency] > 0 ? rates[currency] : 1;
  const [hourly, setHourly] = useState(suggestedHourlyUsd("emerging", 5));
  const hourlyTouched = useRef(false);
  const [materials, setMaterials] = useState(80);
  const [framing, setFraming] = useState(120);
  const [shipping, setShipping] = useState(0);

  // Step 3, how it will sell.
  const [edition, setEdition] = useState<EditionKind>("unique");
  const [editionSize, setEditionSize] = useState(10);
  const [commissionPct, setCommissionPct] = useState(40);
  const [market, setMarket] = useState<MarketKind>("regional");

  // AI advisor, own listings, saved estimates, action feedback.
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<AiPriceSuggestion | null>(null);
  const [aiRawText, setAiRawText] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [ownListings, setOwnListings] = useState<OwnListing[] | null>(null);
  const [saved, setSaved] = useState<SavedEstimate[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draftDone, setDraftDone] = useState(false);

  /** Intl renders XOF as "F CFA 980,000"; artists read "980,000 FCFA". */
  const fmt = (value: number, code: string) =>
    formatCurrency(value, code).replace(/^F\s*CFA\s*(.+)$/, "$1 FCFA");
  const toUsd = (value: number) => (rate > 0 ? value / rate : value);
  const fromUsd = (valueUsd: number) => valueUsd * rate;
  /** A USD figure shown in the chosen currency, rounded for a price list. */
  const price = (valueUsd: number) => fmt(roundPrice(fromUsd(valueUsd), currency), currency);
  /** A USD figure shown exactly enough for the breakdown lines. */
  const exact = (valueUsd: number) => fmt(Math.round(fromUsd(valueUsd)), currency);
  /** Per-cm2 amounts are often under one unit; keep two decimals there. */
  const small = (valueUsd: number) => {
    const value = fromUsd(valueUsd);
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency", currency,
        minimumFractionDigits: value < 10 ? 2 : 0,
        maximumFractionDigits: value < 10 ? 2 : 0,
      }).format(value);
    } catch {
      return `${value.toFixed(2)} ${currency}`;
    }
  };

  const result = useMemo(
    () =>
      computePrice({
        medium,
        stage,
        widthCm,
        heightCm,
        hours,
        hourlyUsd: toUsd(hourly),
        materialsUsd: toUsd(materials),
        framingUsd: toUsd(framing),
        shippingUsd: toUsd(shipping),
        edition,
        editionSize,
        commissionPct,
        market,
      }),
    // toUsd reads rate; rate is the dependency that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [medium, stage, widthCm, heightCm, hours, hourly, materials, framing, shipping, edition, editionSize, commissionPct, market, rate],
  );

  const suggestedHourly = Math.round(fromUsd(suggestedHourlyUsd(stage, years)));

  function applyStage(next: CareerStage, nextYears: number) {
    setStage(next);
    if (!hourlyTouched.current) setHourly(Math.round(fromUsd(suggestedHourlyUsd(next, nextYears))));
  }

  function changeYears(next: number) {
    setYears(next);
    if (!stageTouched.current) applyStage(stageForYears(next), next);
    else if (!hourlyTouched.current) setHourly(Math.round(fromUsd(suggestedHourlyUsd(stage, next))));
  }

  /** Switching currency keeps the real amounts: inputs are converted. */
  function changeCurrency(next: string) {
    const nextRate = rates[next] > 0 ? rates[next] : 1;
    const factor = nextRate / rate;
    const scale = (value: number) => Math.round(value * factor);
    setHourly(scale(hourly));
    setMaterials(scale(materials));
    setFraming(scale(framing));
    setShipping(scale(shipping));
    setCurrency(next);
  }

  function pickLibraryWork(work: LibraryPickerWork) {
    setPicked(work);
    setTitle(work.title);
    if (work.medium.trim()) {
      setMedium(mediumKeyFromText(work.medium));
      setMediumLabel(work.medium.trim());
    }
    if (/^\d{4}$/.test(work.year.trim())) setYear(work.year.trim());
    const parsed = parseDimensions(work.dimensions);
    if (parsed) {
      const factor = parsed.unit === "mm" ? 0.1 : parsed.unit === "in" || parsed.unit === '"' ? 2.54 : 1;
      setWidthCm(Math.round(parsed.width * factor));
      setHeightCm(Math.round(parsed.height * factor));
      setPickedNote(fill(t("priceTool", "pickedFrom"), { title: work.title, dims: work.dimensions }));
    } else {
      setPickedNote(fill(t("priceTool", "pickedNoSize"), { title: work.title }));
    }
  }

  // The artist's own priced listings, for the comparison and the AI.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/listings?mine=1");
        if (!res.ok) throw new Error("listings");
        const data = (await res.json()) as {
          listings?: Array<{ price?: number | null; currency?: string; dimensions?: string }>;
        };
        const rows: OwnListing[] = [];
        for (const row of Array.isArray(data.listings) ? data.listings : []) {
          if (typeof row.price !== "number" || row.price <= 0) continue;
          const rowRate = STATIC_RATES[row.currency || "USD"] || 1;
          const priceUsd = row.price / rowRate;
          const area = dimensionAreaCm2(row.dimensions);
          rows.push({ priceUsd, perCm2Usd: area && area > 0 ? priceUsd / area : null });
        }
        if (!cancelled) setOwnListings(rows);
      } catch {
        if (!cancelled) setOwnListings([]);
      }
    })();
    (async () => {
      try {
        const res = await fetch("/api/saved-work?kind=price-estimate");
        if (!res.ok) return;
        const data = (await res.json()) as { saved?: SavedEstimate[] };
        if (!cancelled && Array.isArray(data.saved)) setSaved(data.saved);
      } catch {
        // Saved estimates are a bonus; the tool works without them.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const ownMedian = ownListings ? median(ownListings.map((row) => row.priceUsd)) : null;
  const ownPerCm2 = ownListings
    ? median(ownListings.map((row) => row.perCm2Usd).filter((v): v is number => v !== null))
    : null;

  async function suggestWithAi() {
    if (aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    setAiRawText(null);
    try {
      const context =
        `Career stage: ${stage}, ${years} years of practice. Edition: ${edition}` +
        (edition === "limited" ? ` of ${editionSize}` : "") +
        `. Market: ${market}. Gallery commission: ${commissionPct}%. Hours worked: ${hours}. ` +
        `Artist net target after commission: $${Math.round(result.artistNetUsd)}. ` +
        `Price per cm2: $${result.perCm2Usd.toFixed(2)}.`;
      const { system, prompt } = buildPriceSuggestionPrompt({
        medium: mediumLabel || t("priceTool", MEDIUM_LABEL_KEYS[medium]),
        widthCm,
        heightCm,
        year: year.trim(),
        costLow: result.floorUsd,
        costRecommended: result.recommendedUsd,
        costHigh: result.ceilingUsd,
        existingPrices: (ownListings ?? []).slice(0, 20).map((row) => Math.round(row.priceUsd)),
        language: LOCALE_NAMES[locale],
        context,
      });
      const reply = await callAiGenerate({ prompt, system, maxTokens: 500 });
      const parsed = parseAiJson<AiPriceSuggestion>(reply.text);
      if (!isValidSuggestion(parsed)) {
        setAiSuggestion(null);
        setAiRawText(reply.text);
        return;
      }
      setAiSuggestion(parsed);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : t("priceTool", "actionFailed"));
    } finally {
      setAiBusy(false);
    }
  }

  function summaryText(): string {
    const name = title.trim() || t("priceTool", "untitled");
    const lines = [
      fill(t("priceTool", "summaryFor"), { title: name }),
      `${mediumLabel || t("priceTool", MEDIUM_LABEL_KEYS[medium])}, ${widthCm} x ${heightCm} cm, ${year.trim()}`,
      "",
      `${t("priceTool", "recommended")}: ${price(result.recommendedUsd)}`,
      `${t("priceTool", "floor")}: ${price(result.floorUsd)}`,
      `${t("priceTool", "ceiling")}: ${price(result.ceilingUsd)}`,
      `${t("priceTool", "artistNet")}: ${exact(result.artistNetUsd)}`,
      ...(commissionPct > 0 ? [`${t("priceTool", "galleryShare")} (${commissionPct}%): ${exact(result.galleryShareUsd)}`] : []),
      `${t("priceTool", "perCm2")}: ${small(result.perCm2Usd)}`,
      "",
      t("priceTool", "breakdown"),
      `${fill(t("priceTool", "bdLabour"), { hours: String(hours), rate: fmt(hourly, currency) })}: ${exact(result.labourUsd)}`,
      `${t("priceTool", "bdBase")}: ${exact(result.baseCostsUsd)}`,
      `${t("priceTool", "bdCost")}: ${exact(result.costUsd)}`,
      `${t("priceTool", "bdCostPlus")}: ${exact(result.costPlusUsd)}`,
      `${fill(t("priceTool", "bdSize"), { bench: small(result.benchmarkPerCm2) })}: ${exact(result.sizeValueUsd)}`,
      `${t("priceTool", "bdBlend")}: ${exact(result.blendedUsd)}`,
      ...(edition !== "unique"
        ? [`${fill(t("priceTool", "bdEdition"), { pct: String(Math.round(result.editionFactor * 100)) })}: ${exact(result.afterEditionUsd)}`]
        : []),
      ...(result.floorApplied ? [`${t("priceTool", "bdFloor")}: ${exact(result.afterEditionUsd)}`] : []),
      `${fill(t("priceTool", "bdMarket"), { mult: String(result.marketMultiplier) })}: ${exact(result.netTargetUsd)}`,
      `${fill(t("priceTool", "bdGrossUp"), { pct: String(commissionPct) })}: ${price(result.recommendedUsd)}`,
    ];
    return lines.join("\n");
  }

  async function copySummary() {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(summaryText());
      setActionNote(t("priceTool", "copied"));
    } catch {
      setActionError(t("priceTool", "actionFailed"));
    }
  }

  function downloadSummary() {
    const blob = new Blob([summaryText()], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(title.trim() || "price-estimate").replace(/[^\w-]+/g, "-").toLowerCase()}-price.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function shareSummary() {
    setActionError(null);
    const text = summaryText();
    try {
      if (navigator.share) {
        await navigator.share({ title: title.trim() || t("priceTool", "recommended"), text });
      } else {
        await navigator.clipboard.writeText(text);
        setActionNote(t("priceTool", "copied"));
      }
    } catch {
      // A cancelled share sheet is not an error worth showing.
    }
  }

  function estimateData(): Record<string, unknown> {
    return {
      title, medium, mediumLabel, widthCm, heightCm, year, years, stage, hours,
      currency, rate, hourly, materials, framing, shipping,
      edition, editionSize, commissionPct, market,
      libraryWorkId: picked?.id ?? null,
      recommendedUsd: Math.round(result.recommendedUsd),
      floorUsd: Math.round(result.floorUsd),
      ceilingUsd: Math.round(result.ceilingUsd),
      artistNetUsd: Math.round(result.artistNetUsd),
    };
  }

  async function saveEstimate() {
    if (busyAction) return;
    setBusyAction("save");
    setActionError(null);
    setActionNote(null);
    try {
      const res = await fetch("/api/saved-work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "price-estimate",
          title: (title.trim() || t("priceTool", "untitled")).slice(0, 200),
          data: estimateData(),
          ...(picked ? { artworkId: picked.id } : {}),
        }),
      });
      if (!res.ok) throw new Error("save");
      const data = (await res.json()) as { saved?: SavedEstimate };
      if (data.saved) setSaved((rows) => [data.saved as SavedEstimate, ...rows]);
      setActionNote(t("priceTool", "savedEstimate"));
    } catch {
      setActionError(t("priceTool", "actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  function loadEstimate(row: SavedEstimate) {
    const d = row.data;
    const savedCurrency = str(d.currency, "USD");
    const savedRate = num(d.rate, STATIC_RATES[savedCurrency] || 1);
    setRates((all) => ({ ...all, [savedCurrency]: savedRate }));
    setCurrency(savedCurrency);
    setTitle(str(d.title, row.title));
    setMedium((Object.keys(MEDIUM_LABEL_KEYS) as MediumKey[]).includes(d.medium as MediumKey) ? (d.medium as MediumKey) : "other");
    setMediumLabel(str(d.mediumLabel, ""));
    setWidthCm(num(d.widthCm, 130));
    setHeightCm(num(d.heightCm, 94));
    setYear(str(d.year, String(new Date().getFullYear())));
    setYears(num(d.years, 5));
    const savedStage = str(d.stage, "emerging") as CareerStage;
    setStage(["emerging", "established", "represented"].includes(savedStage) ? savedStage : "emerging");
    stageTouched.current = true;
    setHours(num(d.hours, 60));
    setHourly(num(d.hourly, 11));
    hourlyTouched.current = true;
    setMaterials(num(d.materials, 0));
    setFraming(num(d.framing, 0));
    setShipping(num(d.shipping, 0));
    const savedEdition = str(d.edition, "unique") as EditionKind;
    setEdition(["unique", "limited", "open"].includes(savedEdition) ? savedEdition : "unique");
    setEditionSize(num(d.editionSize, 10));
    setCommissionPct(num(d.commissionPct, 40));
    const savedMarket = str(d.market, "regional") as MarketKind;
    setMarket(["local", "regional", "international"].includes(savedMarket) ? savedMarket : "regional");
    setPicked(null);
    setPickedNote(null);
    setDraftDone(false);
    setActionNote(null);
    setActionError(null);
  }

  async function deleteEstimate(id: string) {
    try {
      const res = await fetch(`/api/saved-work?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete");
      setSaved((rows) => rows.filter((row) => row.id !== id));
    } catch {
      setActionError(t("priceTool", "actionFailed"));
    }
  }

  async function createDraft() {
    if (busyAction) return;
    if (!title.trim()) {
      setActionError(t("priceTool", "needTitle"));
      return;
    }
    setBusyAction("draft");
    setActionError(null);
    setActionNote(null);
    try {
      const res = await fetch("/api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim().slice(0, 200),
          artist: picked?.artist ?? "",
          year: year.trim(),
          medium: (mediumLabel || t("priceTool", MEDIUM_LABEL_KEYS[medium])).slice(0, 200),
          dimensions: `${widthCm} x ${heightCm} cm`,
          description: picked?.description ?? "",
          ...(picked?.imageUrl ? { imageUrl: picked.imageUrl } : {}),
          price: roundPrice(fromUsd(result.recommendedUsd), currency),
          minPrice: roundPrice(fromUsd(result.floorUsd), currency),
          currency,
          kind: edition === "unique" ? "original" : edition === "limited" ? "edition" : "print",
          editionSize: edition === "limited" ? editionSize : null,
          shippingIncluded: shipping > 0,
          status: "withdrawn",
        }),
      });
      if (!res.ok) throw new Error("draft");
      setDraftDone(true);
      setActionNote(t("priceTool", "draftCreated"));
    } catch {
      setActionError(t("priceTool", "actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  const breakdownRows: Array<{ label: string; valueUsd: number; strong?: boolean }> = [
    { label: fill(t("priceTool", "bdLabour"), { hours: String(hours), rate: fmt(hourly, currency) }), valueUsd: result.labourUsd },
    { label: t("priceTool", "bdBase"), valueUsd: result.baseCostsUsd },
    { label: t("priceTool", "bdCost"), valueUsd: result.costUsd, strong: true },
    { label: t("priceTool", "bdCostPlus"), valueUsd: result.costPlusUsd },
    { label: fill(t("priceTool", "bdSize"), { bench: small(result.benchmarkPerCm2) }), valueUsd: result.sizeValueUsd },
    { label: t("priceTool", "bdBlend"), valueUsd: result.blendedUsd, strong: true },
    ...(edition !== "unique"
      ? [{ label: fill(t("priceTool", "bdEdition"), { pct: String(Math.round(result.editionFactor * 100)) }), valueUsd: result.afterEditionUsd }]
      : []),
    ...(result.floorApplied
      ? [{ label: t("priceTool", "bdFloor"), valueUsd: result.afterEditionUsd }]
      : []),
    { label: fill(t("priceTool", "bdMarket"), { mult: String(result.marketMultiplier) }), valueUsd: result.netTargetUsd, strong: true },
    { label: fill(t("priceTool", "bdGrossUp"), { pct: String(commissionPct) }), valueUsd: result.recommendedUsd, strong: true },
  ];

  const chip = (on: boolean) => `${css.chip} ${on ? css.chipOn : ""}`;
  const sliderFill = (value: number, max: number) => ({
    background: `linear-gradient(90deg, #d2af69 ${Math.min(100, Math.max(0, (value / max) * 100))}%, #ece3d2 ${Math.min(100, Math.max(0, (value / max) * 100))}%)`,
  });
  const rangeSpan = Math.max(result.ceilingUsd - result.floorUsd, 1);
  const rangePos = Math.min(96, Math.max(4, ((result.recommendedUsd - result.floorUsd) / rangeSpan) * 100));
  const equivalents = ["USD", "XOF", "UGX"]
    .filter((code) => code !== currency)
    .map((code) =>
      fmt(roundPrice(result.recommendedUsd * (rates[code] || STATIC_RATES[code] || 1), code), code),
    )
    .join(" · ");
  const displayTitle = title.trim() || t("priceTool", "untitled");
  const displayMedium = mediumLabel || t("priceTool", MEDIUM_LABEL_KEYS[medium]);

  return (
    <div className={css.root}>
      <div className={css.topRow}>
        <p className={css.intro}>{t("priceTool", "intro")}</p>
        <div className={css.progress} aria-hidden="true">
          <span className={css.progressLabel}>{fill(t("priceTool", "stepOf"), { step: "2" })}</span>
          <span className={css.traits}>
            <span className={`${css.trait} ${css.traitOn}`} />
            <span className={`${css.trait} ${css.traitOn}`} />
            <span className={css.trait} />
          </span>
        </div>
      </div>

      <section className={css.hero} aria-label={t("priceTool", "step4")}>
        <div className={css.artwork}>
          {picked?.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={picked.imageUrl} alt={displayTitle} />
          ) : (
            <div className={css.artworkPlaceholder}>
              <span>{displayMedium}</span>
              <strong>{displayTitle}</strong>
              <span>{widthCm} × {heightCm} cm · {year.trim()}</span>
            </div>
          )}
          <div className={css.pickerSlot}>
            <LibraryPicker media="image" onPick={pickLibraryWork} />
          </div>
          <div className={css.cartel}>
            <h2>{displayTitle}</h2>
            <p>
              {displayMedium} · {widthCm} × {heightCm} cm · {year.trim()}
              {edition === "limited" ? ` · ${t("priceTool", "edLimited")} ${editionSize}` : edition === "open" ? ` · ${t("priceTool", "edOpen")}` : ""}
            </p>
          </div>
        </div>

        <div className={css.panel}>
          <p className={css.eyebrow}>{t("priceTool", "recommended")}</p>
          <div className={css.bigPrice}>{price(result.recommendedUsd)}</div>
          <p className={css.equivalents}>{equivalents}</p>

          <div className={css.segmented} role="group" aria-label={t("priceTool", "currency")}>
            {["USD", "XOF", "UGX"].map((code) => (
              <button
                key={code}
                type="button"
                className={currency === code ? css.segOn : ""}
                aria-pressed={currency === code}
                onClick={() => changeCurrency(code)}
              >
                {code === "XOF" ? "FCFA" : code}
              </button>
            ))}
          </div>
          <div className={css.otherCurrency}>
            <label htmlFor="price-other-currency">{t("priceTool", "otherCurrency")}</label>
            <select
              id="price-other-currency"
              value={["USD", "XOF", "UGX"].includes(currency) ? "" : currency}
              onChange={(e) => { if (e.target.value) changeCurrency(e.target.value); }}
            >
              <option value="">···</option>
              {PRICE_CURRENCIES.filter((code) => !["USD", "XOF", "UGX"].includes(code)).map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
            <span>{t("priceTool", "perCm2")} {small(result.perCm2Usd)}</span>
          </div>

          <div className={css.range}>
            <p className={css.rangeLabel}>{t("priceTool", "fairRange")}</p>
            <div className={css.rangeTrack} aria-hidden="true">
              <div className={css.rangeFill} style={{ left: "4%", right: "4%" }} />
              <div className={css.rangeDot} style={{ left: `${rangePos}%` }} />
            </div>
            <div className={css.rangeEnds}>
              <span>{t("priceTool", "floor").split(",")[0]} <strong>{price(result.floorUsd)}</strong></span>
              <span>{t("priceTool", "ceiling").split(",")[0]} <strong>{price(result.ceilingUsd)}</strong></span>
            </div>
            <p className={css.netLine}>
              {commissionPct > 0
                ? fill(t("priceTool", "youKeep"), { net: exact(result.artistNetUsd), pct: String(commissionPct) })
                : fill(t("priceTool", "youKeepDirect"), { net: exact(result.artistNetUsd) })}
            </p>
          </div>

          <hr className={css.divider} />

          <div className={css.sliderBlock}>
            <div className={css.sliderHead}>
              <label htmlFor="price-hours">{t("priceTool", "hours")}</label>
              <span className={css.sliderValue}>{hours} h</span>
            </div>
            <input
              id="price-hours"
              type="range"
              min={0}
              max={300}
              step={1}
              value={Math.min(hours, 300)}
              onChange={(e) => setHours(Number(e.target.value))}
              className={css.slider}
              style={sliderFill(Math.min(hours, 300), 300)}
            />
          </div>

          <div className={css.sliderBlock}>
            <div className={css.sliderHead}>
              <label htmlFor="price-commission">{t("priceTool", "commission")}</label>
              <span className={css.sliderValue}>{commissionPct} %</span>
            </div>
            <input
              id="price-commission"
              type="range"
              min={0}
              max={70}
              step={1}
              value={Math.min(commissionPct, 70)}
              onChange={(e) => setCommissionPct(Number(e.target.value))}
              className={css.slider}
              style={sliderFill(Math.min(commissionPct, 70), 70)}
            />
          </div>

          <div className={css.chips} role="group" aria-label={t("priceTool", "stage")}>
            {(["emerging", "established", "represented"] as CareerStage[]).map((key) => (
              <button
                key={key}
                type="button"
                className={chip(stage === key)}
                aria-pressed={stage === key}
                onClick={() => { stageTouched.current = true; applyStage(key, years); }}
              >
                {t("priceTool", key === "emerging" ? "stageEmerging" : key === "established" ? "stageEstablished" : "stageRepresented")}
              </button>
            ))}
          </div>

          <details className={css.why}>
            <summary>{t("priceTool", "whyPrice")}</summary>
            <div className={css.whyBody}>
              {breakdownRows.map((row) => (
                <div key={row.label} className={css.breakRow}>
                  <span className={row.strong ? css.breakStrong : ""}>{row.label}</span>
                  <strong>{exact(row.valueUsd)}</strong>
                </div>
              ))}
              <p className={css.howText}>
                <strong>{t("priceTool", "howTitle")}.</strong> {t("priceTool", "howText")} {t("priceTool", "rangeHint")}
              </p>
            </div>
          </details>

          <button type="button" className={css.cta} onClick={() => void createDraft()} disabled={busyAction !== null}>
            {busyAction === "draft" ? t("priceTool", "creatingDraft") : t("priceTool", "createDraft")}
          </button>
          <p className={css.ctaNote}>{t("priceTool", "nothingPublished")}</p>
          {actionNote && <p role="status" className={css.note}>{actionNote}</p>}
          {actionError && <p role="alert" className={css.error}>{actionError}</p>}
        </div>
      </section>

      {pickedNote && <p className={css.note} role="status" style={{ margin: 0 }}>{pickedNote}</p>}

      <div className={css.detailsGrid}>
        <section className={css.card} aria-label={t("priceTool", "step1")}>
          <h3>{t("priceTool", "step1")}</h3>
          <p className={css.cardSub}>{t("priceTool", "pickHint")}</p>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span>{t("priceTool", "title")}</span>
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("priceTool", "titlePlaceholder")} />
            </label>
            <label className={css.field}>
              <span>{t("priceTool", "medium")}</span>
              <select value={medium} onChange={(e) => { setMedium(e.target.value as MediumKey); setMediumLabel(""); }}>
                {(Object.keys(MEDIUM_LABEL_KEYS) as MediumKey[]).map((key) => (
                  <option key={key} value={key}>{t("priceTool", MEDIUM_LABEL_KEYS[key])}</option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span>{t("priceTool", "width")}</span>
              <input type="number" min={1} value={widthCm} onChange={(e) => setWidthCm(Number(e.target.value))} />
            </label>
            <label className={css.field}>
              <span>{t("priceTool", "height")}</span>
              <input type="number" min={1} value={heightCm} onChange={(e) => setHeightCm(Number(e.target.value))} />
            </label>
            <label className={css.field}>
              <span>{t("priceTool", "year")}</span>
              <input type="number" min={1900} max={2100} value={year} onChange={(e) => setYear(e.target.value)} />
            </label>
            <div className={css.field}>
              <span>{widthCm} × {heightCm} cm</span>
              <span className={css.hint}>{fill(t("priceTool", "area"), { area: result.areaCm2.toLocaleString("en-US") })}</span>
            </div>
          </div>
        </section>

        <section className={css.card} aria-label={t("priceTool", "step2")}>
          <h3>{t("priceTool", "step2")}</h3>
          <p className={css.cardSub}>{t("priceTool", "costsHint")}</p>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span>{t("priceTool", "years")}</span>
              <input type="number" min={0} max={70} value={years} onChange={(e) => changeYears(Number(e.target.value))} />
              <span className={css.hint}>{t("priceTool", "stageHint")}</span>
            </label>
            <label className={css.field}>
              <span>{t("priceTool", "hours")}</span>
              <input type="number" min={0} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
            </label>
            <label className={css.field}>
              <span>{fill(t("priceTool", "hourlyRate"), { currency: currency === "XOF" ? "FCFA" : currency })}</span>
              <input
                type="number" min={0} value={hourly}
                onChange={(e) => { hourlyTouched.current = true; setHourly(Number(e.target.value)); }}
              />
              <span className={css.hint}>
                {fill(t("priceTool", "hourlySuggested"), { rate: fmt(suggestedHourly, currency) })}{" "}
                {hourly !== suggestedHourly && (
                  <button type="button" className={css.linkBtn} onClick={() => { hourlyTouched.current = false; setHourly(suggestedHourly); }}>
                    {t("priceTool", "useSuggested")}
                  </button>
                )}
              </span>
            </label>
            <label className={css.field}>
              <span>{fill(t("priceTool", "materials"), { currency: currency === "XOF" ? "FCFA" : currency })}</span>
              <input type="number" min={0} value={materials} onChange={(e) => setMaterials(Number(e.target.value))} />
            </label>
            <label className={css.field}>
              <span>{fill(t("priceTool", "framing"), { currency: currency === "XOF" ? "FCFA" : currency })}</span>
              <input type="number" min={0} value={framing} onChange={(e) => setFraming(Number(e.target.value))} />
            </label>
            <label className={css.field}>
              <span>{fill(t("priceTool", "shipping"), { currency: currency === "XOF" ? "FCFA" : currency })}</span>
              <input type="number" min={0} value={shipping} onChange={(e) => setShipping(Number(e.target.value))} />
            </label>
            {currency !== "USD" && (
              <label className={css.field}>
                <span>{t("priceTool", "rateLabel")} {currency === "XOF" ? "FCFA" : currency}</span>
                <input
                  type="number" min={0} step="any" value={rate}
                  onChange={(e) => setRates((all) => ({ ...all, [currency]: Number(e.target.value) }))}
                />
                <span className={css.hint}>{t("priceTool", "rateHint")}</span>
              </label>
            )}
          </div>
        </section>

        <section className={css.card} aria-label={t("priceTool", "step3")}>
          <h3>{t("priceTool", "step3")}</h3>
          <p className={css.cardSub}>{t("priceTool", "commissionHint")}</p>
          <div className={css.formGrid}>
            <div className={css.field}>
              <span>{t("priceTool", "edition")}</span>
              <div className={css.miniChips}>
                <button type="button" className={chip(edition === "unique")} onClick={() => setEdition("unique")}>{t("priceTool", "edUnique")}</button>
                <button type="button" className={chip(edition === "limited")} onClick={() => setEdition("limited")}>{t("priceTool", "edLimited")}</button>
                <button type="button" className={chip(edition === "open")} onClick={() => setEdition("open")}>{t("priceTool", "edOpen")}</button>
              </div>
              <span className={css.hint}>{t("priceTool", "editionHint")}</span>
            </div>
            {edition === "limited" && (
              <label className={css.field}>
                <span>{t("priceTool", "editionSize")}</span>
                <input type="number" min={2} max={10000} value={editionSize} onChange={(e) => setEditionSize(Number(e.target.value))} />
              </label>
            )}
            <div className={css.field}>
              <span>{t("priceTool", "commission")}</span>
              <div className={css.miniChips}>
                <button type="button" className={chip(commissionPct === 0)} onClick={() => setCommissionPct(0)}>{t("priceTool", "direct")}</button>
                <button type="button" className={chip(commissionPct === 40)} onClick={() => setCommissionPct(40)}>{t("priceTool", "gallery40")}</button>
                <button type="button" className={chip(commissionPct === 50)} onClick={() => setCommissionPct(50)}>{t("priceTool", "gallery50")}</button>
              </div>
            </div>
            <label className={css.field}>
              <span>{t("priceTool", "commissionPct")}</span>
              <input type="number" min={0} max={90} value={commissionPct} onChange={(e) => setCommissionPct(Number(e.target.value))} />
            </label>
            <div className={css.field}>
              <span>{t("priceTool", "market")}</span>
              <div className={css.miniChips}>
                <button type="button" className={chip(market === "local")} onClick={() => setMarket("local")}>{t("priceTool", "marketLocal")}</button>
                <button type="button" className={chip(market === "regional")} onClick={() => setMarket("regional")}>{t("priceTool", "marketRegional")}</button>
                <button type="button" className={chip(market === "international")} onClick={() => setMarket("international")}>{t("priceTool", "marketInternational")}</button>
              </div>
              <span className={css.hint}>{t("priceTool", "marketHint")}</span>
            </div>
          </div>
        </section>

        <section className={css.card} aria-label={t("priceTool", "compareTitle")}>
          <h3>{t("priceTool", "compareTitle")}</h3>
          {ownListings !== null && ownMedian !== null ? (
            <>
              <p className={css.cardSub}>
                {fill(t("priceTool", "compareText"), {
                  count: String(ownListings.length),
                  median: price(ownMedian),
                  diff: `${Math.abs(Math.round(((result.recommendedUsd - ownMedian) / ownMedian) * 100))}% ${t("priceTool", result.recommendedUsd >= ownMedian ? "above" : "below")}`,
                })}
              </p>
              {ownPerCm2 !== null && (
                <p className={css.cardSub} style={{ marginTop: 8 }}>
                  {fill(t("priceTool", "comparePerCm2"), { mine: small(ownPerCm2), yours: small(result.perCm2Usd) })}
                </p>
              )}
            </>
          ) : (
            <p className={css.cardSub}>{t("priceTool", "compareNone")}</p>
          )}

          <h3 style={{ marginTop: 26 }}>{t("priceTool", "aiTitle")}</h3>
          <p className={css.cardSub}>{t("priceTool", "aiHint")}</p>
          <div className={css.actions}>
            <button type="button" className={`${css.btn} ${css.btnGold}`} onClick={() => void suggestWithAi()} disabled={aiBusy}>
              {aiBusy ? t("priceTool", "aiThinking") : aiSuggestion ? t("priceTool", "aiAgain") : t("priceTool", "aiButton")}
            </button>
          </div>
          {aiError && <p role="alert" className={css.error}>{aiError}</p>}
          {aiRawText && !aiSuggestion && (
            <>
              <p className={css.error}>{t("priceTool", "aiRaw")}</p>
              <p className={css.rawText}>{aiRawText}</p>
            </>
          )}
          {aiSuggestion && (
            <div className={css.aiBox}>
              <span className={css.eyebrow}>{t("priceTool", "aiLabel")}</span>
              <div className={css.aiPrice}>{price(aiSuggestion.recommended)}</div>
              <p className={css.cardSub}>
                {fill(t("priceTool", "aiRange"), { low: price(aiSuggestion.low), high: price(aiSuggestion.high) })}
              </p>
              <p className={css.cardSub} style={{ marginTop: 8 }}>{aiSuggestion.justification}</p>
              <p className={css.cardSub} style={{ marginTop: 8 }}>
                {fill(t("priceTool", "aiDiff"), {
                  pct: String(Math.abs(Math.round(((aiSuggestion.recommended - result.recommendedUsd) / result.recommendedUsd) * 100))),
                  side: t("priceTool", aiSuggestion.recommended >= result.recommendedUsd ? "above" : "below"),
                })}
              </p>
            </div>
          )}
        </section>

        <section className={css.card} aria-label={t("priceTool", "actionsTitle")}>
          <h3>{t("priceTool", "actionsTitle")}</h3>
          <p className={css.cardSub}>{t("priceTool", "draftHint")}</p>
          <div className={css.actions}>
            <button type="button" className={css.btn} onClick={() => void saveEstimate()} disabled={busyAction !== null}>
              {busyAction === "save" ? t("priceTool", "saving") : t("priceTool", "saveEstimate")}
            </button>
            <button type="button" className={css.btn} onClick={() => void copySummary()}>{t("priceTool", "copySummary")}</button>
            <button type="button" className={css.btn} onClick={downloadSummary}>{t("priceTool", "downloadSummary")}</button>
            <button type="button" className={css.btn} onClick={() => void shareSummary()}>{t("priceTool", "shareSummary")}</button>
            {draftDone && (
              <Link href="/tools/marketplace" className={css.btn}>{t("priceTool", "openMarketplace")}</Link>
            )}
          </div>

          {saved.length > 0 && (
            <>
              <h3 style={{ marginTop: 26 }}>{t("priceTool", "savedTitle")}</h3>
              <div style={{ marginTop: 8 }}>
                {saved.map((row) => (
                  <div key={row.id} className={css.savedRow}>
                    <div>
                      <p className={css.savedTitle}>{row.title}</p>
                      <p className={css.savedMeta}>
                        {formatCurrency(roundPrice(num(row.data.recommendedUsd, 0), "USD"), "USD")}
                        {" · "}
                        {new Date(row.updatedAt).toLocaleDateString(locale === "fr" ? "fr-FR" : "en-GB")}
                      </p>
                    </div>
                    <div className={css.savedBtns}>
                      <button type="button" className={css.btn} onClick={() => loadEstimate(row)}>{t("priceTool", "load")}</button>
                      <button type="button" className={css.btn} onClick={() => void deleteEstimate(row.id)}>{t("priceTool", "delete")}</button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      <div className={css.stickyBar}>
        <span className={css.stickyPrice}>{price(result.recommendedUsd)}</span>
        <button type="button" onClick={() => void createDraft()} disabled={busyAction !== null}>
          {busyAction === "draft" ? t("priceTool", "creatingDraft") : t("priceTool", "createDraft")}
        </button>
      </div>
    </div>
  );
}
