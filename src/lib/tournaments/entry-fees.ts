import { normalizeCountryCode } from "@/lib/reference/countries";
import type { Database } from "@/services/supabase/database.types";

export type EntryFeeTier = Database["public"]["Enums"]["entry_fee_tier"];
export type ChessTitle = Database["public"]["Enums"]["chess_title"];

const ENTRY_FEE_TIERS: readonly EntryFeeTier[] = [
  "standard",
  "titled_players",
  "rating_based",
  "age_based",
  "nationality",
  "oku",
];

export const CHESS_TITLES: readonly ChessTitle[] = [
  "GM",
  "IM",
  "FM",
  "CM",
  "WGM",
  "WIM",
  "WFM",
  "WCM",
];

export const MIN_PAID_FEE_CENTS = 500;

export interface EntryFeeInput {
  tier: EntryFeeTier;
  amount_cents: number;
  titles: ChessTitle[] | null;
  min_rating: number | null;
  max_rating: number | null;
  min_age: number | null;
  max_age: number | null;
  nationality: string | null;
  early_bird_until: string | null;
  early_bird_discount_cents: number | null;
  late_from: string | null;
  late_fee_cents: number | null;
}

export interface EntryFee extends EntryFeeInput {
  id: number;
}

type EntryFeeProblem =
  | "notArray"
  | "tier"
  | "amount"
  | "standardCount"
  | "okuCount"
  | "titles"
  | "rating"
  | "age"
  | "nationality"
  | "earlyBird"
  | "lateFee"
  | "periods";

type EntryFeesResult =
  | { ok: true; fees: EntryFeeInput[] }
  | { ok: false; problem: EntryFeeProblem };

function wholeOrNull(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : undefined;
}

function instantOrNull(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    return undefined;
  }
  return value;
}

function parseFee(raw: unknown): EntryFeeInput | EntryFeeProblem {
  if (!raw || typeof raw !== "object") return "tier";
  const r = raw as Record<string, unknown>;
  if (!ENTRY_FEE_TIERS.includes(r.tier as EntryFeeTier)) return "tier";
  const tier = r.tier as EntryFeeTier;

  const amount = wholeOrNull(r.amount_cents);
  if (
    amount === undefined ||
    amount === null ||
    amount < 0 ||
    (amount > 0 && amount < MIN_PAID_FEE_CENTS)
  ) {
    return "amount";
  }

  let titles: ChessTitle[] | null = null;
  if (r.titles !== undefined && r.titles !== null) {
    if (
      !Array.isArray(r.titles) ||
      !r.titles.every((t) => CHESS_TITLES.includes(t as ChessTitle))
    ) {
      return "titles";
    }
    titles =
      r.titles.length > 0 ? [...new Set(r.titles as ChessTitle[])] : null;
  }
  if ((tier === "titled_players") !== (titles !== null)) return "titles";

  const minRating = wholeOrNull(r.min_rating);
  const maxRating = wholeOrNull(r.max_rating);
  if (minRating === undefined || maxRating === undefined) return "rating";
  const hasRating = minRating !== null || maxRating !== null;
  if ((tier === "rating_based") !== hasRating) return "rating";
  if (
    (minRating !== null && minRating <= 0) ||
    (maxRating !== null && maxRating <= 0) ||
    (minRating !== null && maxRating !== null && minRating > maxRating)
  ) {
    return "rating";
  }

  const minAgeRaw = wholeOrNull(r.min_age);
  const minAge = minAgeRaw === 0 ? null : minAgeRaw;
  const maxAge = wholeOrNull(r.max_age);
  if (minAge === undefined || maxAge === undefined) return "age";
  const hasAge = minAge !== null || maxAge !== null;
  if ((tier === "age_based") !== hasAge) return "age";
  if (
    (minAge !== null && minAge < 0) ||
    (maxAge !== null && maxAge <= 0) ||
    (minAge !== null && maxAge !== null && minAge >= maxAge)
  ) {
    return "age";
  }

  const nationality =
    r.nationality === undefined || r.nationality === null
      ? null
      : normalizeCountryCode(r.nationality);
  if (r.nationality != null && !nationality) return "nationality";
  if ((tier === "nationality") !== (nationality !== null)) {
    return "nationality";
  }

  const earlyUntil = instantOrNull(r.early_bird_until);
  const discount = wholeOrNull(r.early_bird_discount_cents);
  if (earlyUntil === undefined || discount === undefined) return "earlyBird";
  if ((earlyUntil === null) !== (discount === null)) return "earlyBird";
  if (
    discount !== null &&
    (discount <= 0 || amount - discount < MIN_PAID_FEE_CENTS)
  ) {
    return "earlyBird";
  }

  const lateFrom = instantOrNull(r.late_from);
  const lateFee = wholeOrNull(r.late_fee_cents);
  if (lateFrom === undefined || lateFee === undefined) return "lateFee";
  if ((lateFrom === null) !== (lateFee === null)) return "lateFee";
  if (lateFee !== null && (lateFee <= 0 || amount === 0)) return "lateFee";

  if (
    earlyUntil !== null &&
    lateFrom !== null &&
    Date.parse(earlyUntil) > Date.parse(lateFrom)
  ) {
    return "periods";
  }

  return {
    tier,
    amount_cents: amount,
    titles,
    min_rating: minRating,
    max_rating: maxRating,
    min_age: minAge,
    max_age: maxAge,
    nationality,
    early_bird_until: earlyUntil,
    early_bird_discount_cents: discount,
    late_from: lateFrom,
    late_fee_cents: lateFee,
  };
}

export function entryFeesFromInput(raw: unknown): EntryFeesResult {
  if (!Array.isArray(raw)) return { ok: false, problem: "notArray" };
  const fees: EntryFeeInput[] = [];
  for (const item of raw) {
    const fee = parseFee(item);
    if (typeof fee === "string") return { ok: false, problem: fee };
    fees.push(fee);
  }
  const count = (tier: EntryFeeTier) =>
    fees.filter((f) => f.tier === tier).length;
  if (count("standard") > 1) return { ok: false, problem: "standardCount" };
  if (count("oku") > 1) return { ok: false, problem: "okuCount" };
  return { ok: true, fees };
}

export function entryFeeInputOf(fee: EntryFee): EntryFeeInput {
  return {
    tier: fee.tier,
    amount_cents: fee.amount_cents,
    titles: fee.titles && fee.titles.length > 0 ? fee.titles : null,
    min_rating: fee.min_rating,
    max_rating: fee.max_rating,
    min_age: fee.min_age,
    max_age: fee.max_age,
    nationality: fee.nationality,
    early_bird_until: fee.early_bird_until,
    early_bird_discount_cents: fee.early_bird_discount_cents,
    late_from: fee.late_from,
    late_fee_cents: fee.late_fee_cents,
  };
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return Date.parse(a) === Date.parse(b);
}

function sameFee(a: EntryFeeInput, b: EntryFeeInput): boolean {
  return (
    a.tier === b.tier &&
    a.amount_cents === b.amount_cents &&
    (a.titles ?? []).join() === (b.titles ?? []).join() &&
    a.min_rating === b.min_rating &&
    a.max_rating === b.max_rating &&
    a.min_age === b.min_age &&
    a.max_age === b.max_age &&
    a.nationality === b.nationality &&
    sameInstant(a.early_bird_until, b.early_bird_until) &&
    a.early_bird_discount_cents === b.early_bird_discount_cents &&
    sameInstant(a.late_from, b.late_from) &&
    a.late_fee_cents === b.late_fee_cents
  );
}

export function sameEntryFees(
  a: readonly EntryFeeInput[],
  b: readonly EntryFeeInput[],
): boolean {
  if (a.length !== b.length) return false;
  const unmatched = [...b];
  return a.every((fee) => {
    const i = unmatched.findIndex((other) => sameFee(fee, other));
    if (i < 0) return false;
    unmatched.splice(i, 1);
    return true;
  });
}

export function sortedEntryFees<T extends { id: number }>(
  fees: readonly T[] | null | undefined,
): T[] {
  return [...(fees ?? [])].sort((a, b) => a.id - b.id);
}

interface LegacyFeeTier {
  entry_fee_id: number;
  type: string;
  amount_cents: number;
  valid_until?: string;
  titles?: ChessTitle[];
  rating_min?: number;
  rating_max?: number;
  age_min?: number;
  age_max?: number;
  oku?: boolean;
}

interface LegacyEntryFees {
  standard: { entry_fee_id: number; amount_cents: number };
  additional: LegacyFeeTier[];
}

export function entryFeeLabelAt(fee: EntryFee, now: Date): string {
  return fee.tier === "standard" &&
    fee.early_bird_until !== null &&
    now < new Date(fee.early_bird_until)
    ? "early_bird"
    : fee.tier;
}

function legacyTierOf(fee: EntryFee): LegacyFeeTier | null {
  const base = {
    entry_fee_id: fee.id,
    type: fee.tier,
    amount_cents: fee.amount_cents,
  };
  if (fee.tier === "titled_players")
    return { ...base, titles: fee.titles ?? [] };
  if (fee.tier === "rating_based") {
    return {
      ...base,
      ...(fee.min_rating !== null ? { rating_min: fee.min_rating } : {}),
      ...(fee.max_rating !== null ? { rating_max: fee.max_rating } : {}),
    };
  }
  if (fee.tier === "age_based") {
    return {
      ...base,
      ...(fee.min_age !== null ? { age_min: fee.min_age } : {}),
      ...(fee.max_age !== null ? { age_max: fee.max_age - 1 } : {}),
    };
  }
  if (fee.tier === "oku") return { ...base, oku: true };
  return null;
}

export function legacyTierOfEntryFee(fee: EntryFee): LegacyFeeTier {
  return (
    legacyTierOf(fee) ?? {
      entry_fee_id: fee.id,
      type: fee.tier,
      amount_cents: fee.amount_cents,
    }
  );
}

export function legacyEntryFees(
  fees: readonly EntryFee[] | null | undefined,
): LegacyEntryFees {
  const sorted = sortedEntryFees(fees);
  const standard = sorted.find((f) => f.tier === "standard");
  const additional: LegacyFeeTier[] = [];
  if (
    standard?.early_bird_until &&
    standard.early_bird_discount_cents !== null
  ) {
    additional.push({
      entry_fee_id: standard.id,
      type: "early_bird",
      amount_cents: standard.amount_cents - standard.early_bird_discount_cents,
      valid_until: standard.early_bird_until,
    });
  }
  for (const fee of sorted) {
    const tier = legacyTierOf(fee);
    if (tier) additional.push(tier);
  }
  return {
    standard: {
      entry_fee_id: standard?.id ?? 0,
      amount_cents: standard?.amount_cents ?? 0,
    },
    additional,
  };
}
