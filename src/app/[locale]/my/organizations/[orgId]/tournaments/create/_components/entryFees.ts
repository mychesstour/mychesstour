import {
  DEFAULT_TIME_ZONE,
  toInstantInTimeZone,
  toLocalDateTimeInput,
} from "@/lib/tournaments/datetime";
import {
  entryFeeInputOf,
  sortedEntryFees,
  type ChessTitle,
  type EntryFee,
  type EntryFeeInput,
} from "@/lib/tournaments/entry-fees";
import { newRowId } from "./rowId";
import type { FeesData, FeeTier, TierType } from "../types";

export const TIER_TYPES: TierType[] = [
  "titled_players",
  "rating_based",
  "age_based",
  "nationality",
  "oku",
];

export const LATE_START_WINDOW_HOURS = { earliest: 72, latest: 24 } as const;
export const DEFAULT_LATE_START_HOURS = 48;

const HOUR_MS = 3_600_000;

export function toCents(amount: number | ""): number {
  return amount === "" ? 0 : Math.round(Number(amount) * 100);
}

function fromCents(cents: number | null | undefined): number | "" {
  return typeof cents === "number" && Number.isFinite(cents) ? cents / 100 : "";
}

function boundOrNull(value: number | ""): number | null {
  return value === "" ? null : Number(value);
}

export function earlyBirdUntil(
  { until, source }: NonNullable<FeesData["earlyBird"]>,
  timeZone: string,
): string | null {
  if (!until) return null;
  return source && toLocalDateTimeInput(source, timeZone) === until
    ? source
    : toInstantInTimeZone(until, timeZone);
}

export function lateFrom(
  registrationDeadline: string | null,
  hoursBefore: number | null,
): string | null {
  const deadline = Date.parse(registrationDeadline ?? "");
  if (Number.isNaN(deadline) || hoursBefore === null) return null;
  return new Date(Math.round(deadline - hoursBefore * HOUR_MS)).toISOString();
}

export function lateStartOf(
  late: FeesData["late"],
  registrationDeadline: string | null,
): string | null {
  if (!late) return null;
  return late.startedAt ?? lateFrom(registrationDeadline, late.hoursBefore);
}

export function hoursBeforeDeadline(
  registrationDeadline: string | null,
  start: string,
): number | null {
  const hours =
    (Date.parse(registrationDeadline ?? "") - Date.parse(start)) / HOUR_MS;
  return Number.isNaN(hours) ? null : hours;
}

export interface FeeOffsets {
  earlyBirdDiscountCents: number;
  lateFeeCents: number;
}

export function offsetsOf(data: FeesData, tier: FeeTier | null): FeeOffsets {
  const own = tier !== null && !data.sameOffsets;
  const amount = tier === null ? data.standardFee : tier.amount;
  if (toCents(amount) === 0) {
    return { earlyBirdDiscountCents: 0, lateFeeCents: 0 };
  }
  return {
    earlyBirdDiscountCents: data.earlyBird
      ? toCents(own ? tier.earlyBirdDiscount : data.earlyBird.discount)
      : 0,
    lateFeeCents: data.late ? toCents(own ? tier.lateFee : data.late.fee) : 0,
  };
}

export interface PeriodPrice {
  period: "early" | "normal" | "late";
  cents: number;
}

export function pricesOf(data: FeesData, tier: FeeTier | null): PeriodPrice[] {
  const normal = toCents(tier ? tier.amount : data.standardFee);
  const { earlyBirdDiscountCents, lateFeeCents } = offsetsOf(data, tier);
  const prices: PeriodPrice[] = [{ period: "normal", cents: normal }];
  if (normal === 0) return prices;
  if (data.earlyBird) {
    prices.unshift({ period: "early", cents: normal - earlyBirdDiscountCents });
  }
  if (data.late) prices.push({ period: "late", cents: normal + lateFeeCents });
  return prices;
}

export interface FeeSchedule {
  timeZone?: string;
  registrationDeadline?: string | null;
}

function conditionOf(tier: FeeTier): Partial<EntryFeeInput> {
  switch (tier.type) {
    case "titled_players":
      return {
        titles: tier.titles.length > 0 ? (tier.titles as ChessTitle[]) : null,
      };
    case "rating_based":
      return {
        min_rating: boundOrNull(tier.ratingFrom) || null,
        max_rating: boundOrNull(tier.ratingTo),
      };
    case "age_based": {
      const max = boundOrNull(tier.ageTo);
      return {
        min_age: boundOrNull(tier.ageFrom) || null,
        max_age: max === null ? null : max + 1,
      };
    }
    case "nationality":
      return { nationality: tier.nationality || null };
    case "oku":
      return {};
  }
}

export function toEntryFees(
  data: FeesData,
  {
    timeZone = DEFAULT_TIME_ZONE,
    registrationDeadline = null,
  }: FeeSchedule = {},
): EntryFeeInput[] {
  const early = data.earlyBird
    ? earlyBirdUntil(data.earlyBird, timeZone)
    : null;
  const late = lateStartOf(data.late, registrationDeadline);

  const feeOf = (tier: FeeTier | null): EntryFeeInput => {
    const { earlyBirdDiscountCents, lateFeeCents } = offsetsOf(data, tier);
    const hasEarly = early !== null && earlyBirdDiscountCents > 0;
    const hasLate = late !== null && lateFeeCents > 0;
    return {
      tier: tier?.type ?? "standard",
      amount_cents: toCents(tier ? tier.amount : data.standardFee),
      titles: null,
      min_rating: null,
      max_rating: null,
      min_age: null,
      max_age: null,
      nationality: null,
      ...(tier && conditionOf(tier)),
      early_bird_until: hasEarly ? early : null,
      early_bird_discount_cents: hasEarly ? earlyBirdDiscountCents : null,
      late_from: hasLate ? late : null,
      late_fee_cents: hasLate ? lateFeeCents : null,
    };
  };

  return [
    ...(data.standardFee === "" ? [] : [feeOf(null)]),
    ...data.tiers.map(feeOf),
    ...data.preservedFees,
  ];
}

function samePeriod(a: string | null, b: string | null): boolean {
  return a === null || (b !== null && Date.parse(a) === Date.parse(b));
}

export function fromEntryFees(
  rows: readonly EntryFee[] | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
  registrationDeadline: string | null = null,
  publishedAsOf: Date | null = null,
): FeesData {
  const fees = sortedEntryFees(rows).map(entryFeeInputOf);
  const paid = fees.filter((fee) => fee.amount_cents > 0);
  const periodsOf = (key: "early_bird_until" | "late_from") =>
    [...paid]
      .sort(
        (a, b) => Number(b.tier === "standard") - Number(a.tier === "standard"),
      )
      .find((fee) => fee[key] !== null) ?? null;
  const early = periodsOf("early_bird_until");
  const late = registrationDeadline ? periodsOf("late_from") : null;

  const standard = fees.find((fee) => fee.tier === "standard") ?? null;
  const sharedEarly =
    (standard && standard.amount_cents > 0 ? standard : early)
      ?.early_bird_discount_cents ?? null;
  const sharedLate =
    (standard && standard.amount_cents > 0 ? standard : late)?.late_fee_cents ??
    null;

  const data: FeesData = {
    ...NO_FEES,
    standardFee: standard ? fromCents(standard.amount_cents) : "",
    earlyBird: early?.early_bird_until
      ? {
          discount: fromCents(sharedEarly ?? 0),
          until: toLocalDateTimeInput(early.early_bird_until, timeZone),
          source: early.early_bird_until,
        }
      : null,
    late:
      late?.late_from && registrationDeadline
        ? {
            fee: fromCents(sharedLate ?? 0),
            hoursBefore: hoursBeforeDeadline(
              registrationDeadline,
              late.late_from,
            ),
            ...(publishedAsOf &&
              publishedAsOf >= new Date(late.late_from) && {
                startedAt: late.late_from,
              }),
          }
        : null,
    tiers: [],
    preservedFees: [],
  };

  for (const fee of fees) {
    if (fee.tier === "standard") continue;
    if (
      !samePeriod(fee.early_bird_until, early?.early_bird_until ?? null) ||
      !samePeriod(fee.late_from, late?.late_from ?? null)
    ) {
      data.preservedFees.push(fee);
      continue;
    }
    if (
      fee.amount_cents > 0 &&
      (fee.early_bird_discount_cents !== sharedEarly ||
        fee.late_fee_cents !== sharedLate)
    ) {
      data.sameOffsets = false;
    }
    data.tiers.push({
      ...blankTier(fee.tier),
      amount: fromCents(fee.amount_cents),
      titles: fee.titles ?? [],
      ratingFrom: fee.tier === "rating_based" ? (fee.min_rating ?? 0) : 0,
      ratingTo: fee.max_rating ?? "",
      ageFrom: fee.tier === "age_based" ? (fee.min_age ?? 0) : 0,
      ageTo: fee.max_age === null ? "" : fee.max_age - 1,
      nationality: fee.nationality ?? "",
      earlyBirdDiscount: fromCents(fee.early_bird_discount_cents ?? 0),
      lateFee: fromCents(fee.late_fee_cents ?? 0),
    });
  }

  return data;
}

export const NO_FEES: FeesData = {
  standardFee: "",
  earlyBird: null,
  late: null,
  sameOffsets: true,
  tiers: [],
  preservedFees: [],
};

export function blankTier(type: TierType): FeeTier {
  return {
    id: newRowId(),
    type,
    amount: "",
    titles: [],
    ratingFrom: 0,
    ratingTo: "",
    ageFrom: 0,
    ageTo: "",
    nationality: "",
    earlyBirdDiscount: "",
    lateFee: "",
  };
}
