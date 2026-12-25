// Mapping between the wizard's fee tiers and `tournament_entry_fees` rows.
//
// The wizard shows the standard fee's early bird as its own "Early Bird" tier
// with a price; a row stores it as a discount off the standard fee. Its age
// tier says "from X to Y years old"; a row stores `max_age` exclusive (Y + 1).
// What the wizard has no editor for is carried through untouched.

import {
  DEFAULT_TIME_ZONE,
  toCalendarDateInTimeZone,
  utcOffsetInTimeZone,
} from "@/lib/tournaments/datetime";
import {
  entryFeeInputOf,
  sortedEntryFees,
  type ChessTitle,
  type EntryFee,
  type EntryFeeInput,
} from "@/lib/tournaments/entry-fees";
import type { FeePeriods, FeesData, FeeTier, TierType } from "../types";

/** The tiers the wizard can edit, in the order its "Add Fee Tier" menu lists them. */
export const TIER_TYPES: TierType[] = [
  "early_bird",
  "titled_players",
  "rating_based",
  "age_based",
  "oku",
];

const NO_PERIODS: FeePeriods = {
  early_bird_until: null,
  early_bird_discount_cents: null,
  late_from: null,
  late_fee_cents: null,
};

function toCents(amount: number | ""): number {
  return amount === "" ? 0 : Math.round(Number(amount) * 100);
}

function fromCents(cents: number | null | undefined): number | "" {
  return typeof cents === "number" && Number.isFinite(cents) ? cents / 100 : "";
}

function boundOrNull(value: number | ""): number | null {
  return value === "" ? null : Number(value);
}

function boundOrEmpty(value: number | null | undefined): number | "" {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

/**
 * A wizard date ("2026-02-19") → the instant that day ends in the venue's
 * timezone ("2026-02-19T23:59:59+08:00"), so "on or before this date" holds
 * all day at the venue.
 */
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

function validUntilFor(tier: FeeTier, timeZone: string): string {
  if (
    tier.validUntilSource &&
    toCalendarDateInTimeZone(tier.validUntilSource, timeZone) ===
      tier.validUntil
  ) {
    return tier.validUntilSource;
  }
  return toValidUntilTimestamp(tier.validUntil, timeZone);
}

function emptyFee(tier: EntryFeeInput["tier"], amount: number): EntryFeeInput {
  return {
    tier,
    amount_cents: amount,
    titles: null,
    min_rating: null,
    max_rating: null,
    min_age: null,
    max_age: null,
    nationality: null,
    ...NO_PERIODS,
  };
}

function feeOfTier(tier: FeeTier): EntryFeeInput | null {
  const fee = {
    ...emptyFee("standard", toCents(tier.amount)),
    ...(tier.periods ?? NO_PERIODS),
  };
  switch (tier.type) {
    case "titled_players":
      return {
        ...fee,
        tier: tier.type,
        titles: tier.titles.length > 0 ? (tier.titles as ChessTitle[]) : null,
      };
    case "rating_based": {
      const min = boundOrNull(tier.ratingFrom);
      return {
        ...fee,
        tier: tier.type,
        min_rating: min === 0 ? null : min,
        max_rating: boundOrNull(tier.ratingTo),
      };
    }
    case "age_based": {
      const min = boundOrNull(tier.ageFrom);
      const max = boundOrNull(tier.ageTo);
      return {
        ...fee,
        tier: tier.type,
        min_age: min === 0 ? null : min,
        max_age: max === null ? null : max + 1,
      };
    }
    case "oku":
      return { ...fee, tier: tier.type };
    default:
      return null;
  }
}

/**
 * Wizard fee state → the fee rows to save. The early bird ends when its last
 * day ends at the venue (`timeZone`), or at the deadline if that's sooner.
 */
export function toEntryFees(
  data: FeesData,
  timeZone: string = DEFAULT_TIME_ZONE,
  registrationDeadline: string | null = null,
): EntryFeeInput[] {
  const fees: EntryFeeInput[] = [];

  if (data.standardFee !== "") {
    const standard = emptyFee("standard", toCents(data.standardFee));
    const earlyBird = data.tiers.find((t) => t.type === "early_bird");
    if (earlyBird?.validUntil) {
      const until = validUntilFor(earlyBird, timeZone);
      standard.early_bird_until =
        registrationDeadline &&
        Date.parse(registrationDeadline) < Date.parse(until)
          ? registrationDeadline
          : until;
      standard.early_bird_discount_cents =
        standard.amount_cents - toCents(earlyBird.amount);
    }
    if (data.standardLate) Object.assign(standard, data.standardLate);
    fees.push(standard);
  }

  for (const tier of data.tiers) {
    const fee = feeOfTier(tier);
    if (fee) fees.push(fee);
  }

  return [...fees, ...data.preservedFees];
}

/** Fee rows (from the DB) → wizard fee state for editing. */
export function fromEntryFees(
  rows: readonly EntryFee[] | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
): FeesData {
  const data: FeesData = {
    standardFee: "",
    tiers: [],
    standardLate: null,
    preservedFees: [],
  };
  const seen = new Set<string>();

  for (const row of sortedEntryFees(rows)) {
    const fee = entryFeeInputOf(row);
    if (fee.tier === "nationality" || seen.has(fee.tier)) {
      data.preservedFees.push(fee);
      continue;
    }
    seen.add(fee.tier);

    if (fee.tier === "standard") {
      data.standardFee = fromCents(fee.amount_cents);
      if (fee.late_from !== null || fee.late_fee_cents !== null) {
        data.standardLate = {
          late_from: fee.late_from,
          late_fee_cents: fee.late_fee_cents,
        };
      }
      if (fee.early_bird_until && fee.early_bird_discount_cents !== null) {
        data.tiers.unshift({
          ...blankTier("early_bird"),
          amount: fromCents(fee.amount_cents - fee.early_bird_discount_cents),
          validUntil: fromValidUntilTimestamp(fee.early_bird_until, timeZone),
          validUntilSource: fee.early_bird_until,
        });
      }
      continue;
    }

    data.tiers.push({
      ...blankTier(fee.tier),
      amount: fromCents(fee.amount_cents),
      titles: fee.titles ?? [],
      ratingFrom: fee.tier === "rating_based" ? (fee.min_rating ?? 0) : "",
      ratingTo: boundOrEmpty(fee.max_rating),
      ageFrom: fee.tier === "age_based" ? (fee.min_age ?? 0) : "",
      ageTo: fee.max_age === null ? "" : fee.max_age - 1,
      periods: {
        early_bird_until: fee.early_bird_until,
        early_bird_discount_cents: fee.early_bird_discount_cents,
        late_from: fee.late_from,
        late_fee_cents: fee.late_fee_cents,
      },
    });
  }

  return data;
}

function blankTier(type: TierType): FeeTier {
  return {
    type,
    amount: "",
    validUntil: "",
    titles: [],
    ratingFrom: "",
    ratingTo: "",
    ageFrom: "",
    ageTo: "",
  };
}
