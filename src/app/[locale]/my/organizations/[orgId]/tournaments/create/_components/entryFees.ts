import {
  DEFAULT_TIME_ZONE,
  toCalendarDateInTimeZone,
  toInstantInTimeZone,
  utcOffsetInTimeZone,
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

export const LATE_START_HOURS = [72, 48, 36, 24] as const;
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

export function toValidUntilTimestamp(
  date: string,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  const offset = utcOffsetInTimeZone(timeZone, new Date(`${date}T12:00:00Z`));
  return `${date}T23:59:59${offset}`;
}

export function fromValidUntilTimestamp(
  value: string | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  return toCalendarDateInTimeZone(value, timeZone);
}

export function earlyBirdUntil(
  earlyBird: NonNullable<FeesData["earlyBird"]>,
  timeZone: string,
): string | null {
  if (!earlyBird.lastDay) return null;
  if (
    earlyBird.source &&
    toCalendarDateInTimeZone(earlyBird.source, timeZone) === earlyBird.lastDay
  ) {
    return earlyBird.source;
  }
  return toValidUntilTimestamp(earlyBird.lastDay, timeZone);
}

function roundOneMs(startDate: string, timeZone: string): number {
  return Date.parse(toInstantInTimeZone(`${startDate}T00:00`, timeZone));
}

export function lateFrom(
  startDate: string,
  hoursBefore: number,
  timeZone: string,
): string | null {
  const roundOne = roundOneMs(startDate, timeZone);
  if (!startDate || Number.isNaN(roundOne)) return null;
  return new Date(Math.round(roundOne - hoursBefore * HOUR_MS)).toISOString();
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

export interface FeeSchedule {
  timeZone?: string;
  registrationDeadline?: string | null;
  startDate?: string;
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
    startDate = "",
  }: FeeSchedule = {},
): EntryFeeInput[] {
  const until = data.earlyBird
    ? earlyBirdUntil(data.earlyBird, timeZone)
    : null;
  const early =
    until &&
    registrationDeadline &&
    Date.parse(registrationDeadline) < Date.parse(until)
      ? registrationDeadline
      : until;
  const late = data.late
    ? lateFrom(startDate, data.late.hoursBefore, timeZone)
    : null;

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
  startDate: string = "",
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
  const late = startDate ? periodsOf("late_from") : null;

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
          lastDay: fromValidUntilTimestamp(early.early_bird_until, timeZone),
          source: early.early_bird_until,
        }
      : null,
    late: late?.late_from
      ? {
          fee: fromCents(sharedLate ?? 0),
          hoursBefore:
            (roundOneMs(startDate, timeZone) - Date.parse(late.late_from)) /
            HOUR_MS,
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
