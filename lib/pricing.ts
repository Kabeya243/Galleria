// Price My Work: the pricing algorithm, kept pure and documented so the
// tool can show every step. All money here is USD; the component converts
// inputs and outputs with an editable rate.
//
// How a price is built, in order:
// 1. Cost: labour (hours x hourly rate) + materials + framing.
// 2. Cost-plus value: that cost with a 30% margin, so the work pays more
//    than it cost to make.
// 3. Size value: a price-per-cm2 benchmark for the medium and career
//    stage, applied to a dampened area. Area is dampened with a 0.85
//    power around 1000 cm2, so a very large work grows in price without
//    exploding, and a small work keeps most of its per-cm2 value.
// 4. Blend: half cost-plus, half size value. A work that took long hours
//    is not dragged down to its size alone, and a fast large work is not
//    priced on hours alone. The blend never falls below the plain cost
//    (you should not lose money on a sale) nor below a floor for the
//    career stage (small works still carry a real price).
// 5. Edition: a unique work keeps the full value. Each copy of a limited
//    edition is worth a share that falls with the edition size
//    (0.9 / sqrt(n), between 12% and 60% of the unique value). An open
//    print is 8%. The cost floor for a copy is the labour shared across
//    the edition plus one copy's materials and framing.
// 6. Market: local buyers x0.85, regional x1, international x1.15.
// 7. Commission gross-up: the asking price is raised so that after the
//    gallery share and the shipping cost, the artist still nets the
//    target from steps 4 to 6. Direct sale is 0%.
// 8. Range: the floor is the higher of plain cost recovery and 75% of
//    the target, grossed up the same way. The ceiling is 135% of the
//    target, the top a gallery could reasonably ask.
//
// The benchmarks below are starting points for a conversation with
// yourself, not market data. They are shown in the tool and the hourly
// rate and exchange rate stay editable.

export type CareerStage = "emerging" | "established" | "represented";
export type EditionKind = "unique" | "limited" | "open";
export type MarketKind = "local" | "regional" | "international";

export const MEDIUM_KEYS = [
  "charcoal",
  "graphite",
  "pastel",
  "acrylic",
  "oil",
  "mixed",
  "collage",
  "photoPrint",
  "sculpture",
  "other",
] as const;
export type MediumKey = (typeof MEDIUM_KEYS)[number];

/** USD per cm2 by medium for an emerging artist. */
export const BENCHMARK_EMERGING: Record<MediumKey, number> = {
  charcoal: 0.1,
  graphite: 0.08,
  pastel: 0.1,
  acrylic: 0.14,
  oil: 0.18,
  mixed: 0.12,
  collage: 0.1,
  photoPrint: 0.04,
  sculpture: 0.25,
  other: 0.1,
};

/** Career stage multiplies the emerging benchmark. */
export const STAGE_MULTIPLIER: Record<CareerStage, number> = {
  emerging: 1,
  established: 2.2,
  represented: 4.5,
};

/** Suggested hourly rate in USD by stage, before the years adjustment. */
export const STAGE_HOURLY_USD: Record<CareerStage, number> = {
  emerging: 10,
  established: 25,
  represented: 50,
};

/** Minimum artist net for a unique work, USD, by stage. */
export const STAGE_FLOOR_USD: Record<CareerStage, number> = {
  emerging: 150,
  established: 400,
  represented: 1000,
};

export const MARKET_MULTIPLIER: Record<MarketKind, number> = {
  local: 0.85,
  regional: 1,
  international: 1.15,
};

export const COST_MARGIN = 1.3;
export const AREA_DAMPING = 0.85;
export const AREA_REFERENCE_CM2 = 1000;

/** Static starting rates, units per 1 USD. Editable in the tool; these
 * are round starting points, not live rates. */
export const STATIC_RATES: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  CHF: 0.88,
  UGX: 3700,
  KES: 129,
  XOF: 600,
  ZAR: 18.2,
};

export const PRICE_CURRENCIES = Object.keys(STATIC_RATES);

/** Suggested hourly rate: stage base plus 2% per year of experience,
 * capped at 20 years. The artist can always type their own rate. */
export function suggestedHourlyUsd(stage: CareerStage, years: number): number {
  const cappedYears = Math.min(20, Math.max(0, years || 0));
  return Math.round(STAGE_HOURLY_USD[stage] * (1 + cappedYears * 0.02));
}

/** Stage suggested by years of practice, until the artist picks one. */
export function stageForYears(years: number): CareerStage {
  if (years >= 10) return "established";
  return "emerging";
}

export function benchmarkPerCm2(medium: MediumKey, stage: CareerStage): number {
  return BENCHMARK_EMERGING[medium] * STAGE_MULTIPLIER[stage];
}

/** Dampened area so price grows slower than size for very large works. */
export function effectiveAreaCm2(areaCm2: number): number {
  if (!(areaCm2 > 0)) return 0;
  return AREA_REFERENCE_CM2 * Math.pow(areaCm2 / AREA_REFERENCE_CM2, AREA_DAMPING);
}

export function editionFactor(kind: EditionKind, editionSize: number): number {
  if (kind === "unique") return 1;
  if (kind === "open") return 0.08;
  const n = Math.max(2, Math.floor(editionSize) || 2);
  return Math.min(0.6, Math.max(0.12, 0.9 / Math.sqrt(n)));
}

export type PriceInput = {
  medium: MediumKey;
  stage: CareerStage;
  widthCm: number;
  heightCm: number;
  hours: number;
  hourlyUsd: number;
  materialsUsd: number;
  framingUsd: number;
  shippingUsd: number;
  edition: EditionKind;
  editionSize: number;
  commissionPct: number;
  market: MarketKind;
};

export type PriceBreakdown = {
  areaCm2: number;
  effectiveAreaCm2: number;
  benchmarkPerCm2: number;
  labourUsd: number;
  baseCostsUsd: number;
  costUsd: number;
  costPlusUsd: number;
  sizeValueUsd: number;
  blendedUsd: number;
  /** True when the cost or stage floor raised the value above the blend. */
  floorApplied: boolean;
  editionFactor: number;
  afterEditionUsd: number;
  marketMultiplier: number;
  /** What the artist should net, before shipping recovery. */
  netTargetUsd: number;
  shippingUsd: number;
  commissionPct: number;
  /** Asking prices, grossed up for commission and shipping. */
  floorUsd: number;
  recommendedUsd: number;
  ceilingUsd: number;
  /** Artist net at the recommended price, after commission and shipping. */
  artistNetUsd: number;
  galleryShareUsd: number;
  perCm2Usd: number;
};

function grossUp(netTarget: number, shipping: number, commissionPct: number): number {
  const keep = 1 - Math.min(90, Math.max(0, commissionPct)) / 100;
  return (netTarget + Math.max(0, shipping)) / keep;
}

export function computePrice(input: PriceInput): PriceBreakdown {
  const width = Math.max(0, input.widthCm || 0);
  const height = Math.max(0, input.heightCm || 0);
  const area = width * height;
  const effArea = effectiveAreaCm2(area);
  const benchmark = benchmarkPerCm2(input.medium, input.stage);

  const labour = Math.max(0, input.hours || 0) * Math.max(0, input.hourlyUsd || 0);
  const baseCosts = Math.max(0, input.materialsUsd || 0) + Math.max(0, input.framingUsd || 0);
  const cost = labour + baseCosts;
  const costPlus = cost * COST_MARGIN;
  const sizeValue = effArea * benchmark;

  const factor = editionFactor(input.edition, input.editionSize);
  const copies = input.edition === "limited" ? Math.max(2, Math.floor(input.editionSize) || 2) : 1;
  // Cost floor for one copy: shared labour, own materials and framing.
  const copyCostFloor =
    input.edition === "unique" ? cost : labour / copies + baseCosts;
  const stageFloor = STAGE_FLOOR_USD[input.stage] * (input.edition === "unique" ? 1 : factor);

  const blended = 0.5 * costPlus + 0.5 * sizeValue;
  const afterEditionRaw = blended * factor;
  const afterEdition = Math.max(afterEditionRaw, copyCostFloor, stageFloor);
  const floorApplied = afterEdition > afterEditionRaw + 0.01;

  const marketMultiplier = MARKET_MULTIPLIER[input.market];
  const netTarget = afterEdition * marketMultiplier;
  const shipping = Math.max(0, input.shippingUsd || 0);
  const commissionPct = Math.min(90, Math.max(0, input.commissionPct || 0));

  const recommended = grossUp(netTarget, shipping, commissionPct);
  const floorNet = Math.max(copyCostFloor * marketMultiplier, netTarget * 0.75);
  const floor = Math.min(recommended, grossUp(floorNet, shipping, commissionPct));
  const ceiling = grossUp(netTarget * 1.35, shipping, commissionPct);

  const keep = 1 - commissionPct / 100;
  return {
    areaCm2: area,
    effectiveAreaCm2: effArea,
    benchmarkPerCm2: benchmark,
    labourUsd: labour,
    baseCostsUsd: baseCosts,
    costUsd: cost,
    costPlusUsd: costPlus,
    sizeValueUsd: sizeValue,
    blendedUsd: blended,
    floorApplied,
    editionFactor: factor,
    afterEditionUsd: afterEdition,
    marketMultiplier,
    netTargetUsd: netTarget,
    shippingUsd: shipping,
    commissionPct,
    floorUsd: floor,
    recommendedUsd: recommended,
    ceilingUsd: ceiling,
    artistNetUsd: recommended * keep - shipping,
    galleryShareUsd: recommended * (commissionPct / 100),
    perCm2Usd: area > 0 ? recommended / area : 0,
  };
}

/** Round a price to a number a human would write on a price list. */
export function roundPrice(value: number, currency: string): number {
  if (!(value > 0)) return 0;
  if (currency === "UGX" || currency === "XOF" || currency === "KES") {
    const step = value >= 1_000_000 ? 50_000 : value >= 100_000 ? 10_000 : 5_000;
    return Math.max(step, Math.round(value / step) * step);
  }
  if (value >= 10_000) return Math.round(value / 500) * 500;
  if (value >= 2_000) return Math.round(value / 100) * 100;
  if (value >= 500) return Math.round(value / 50) * 50;
  if (value >= 100) return Math.round(value / 10) * 10;
  return Math.round(value / 5) * 5;
}

export function median(values: number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
