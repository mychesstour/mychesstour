import type messages from "@/i18n/messages/en.json";
import { MIN_PAID_FEE_CENTS } from "@/lib/tournaments/entry-fees";
import {
  DEFAULT_TIME_ZONE,
  toInstantInTimeZone,
} from "@/lib/tournaments/datetime";
import type { FeesData, FeeTier } from "../types";
import {
  LATE_START_WINDOW_HOURS,
  earlyBirdUntil,
  lateStartOf,
  offsetsOf,
  toCents,
} from "./entryFees";

export type ErrorKey = keyof (typeof messages)["Wizard"]["fees"]["errors"];

type TierErrors = Partial<
  Record<
    | "amount"
    | "titles"
    | "rating"
    | "age"
    | "nationality"
    | "earlyBirdDiscount"
    | "lateFee",
    ErrorKey
  >
>;

export type FeesErrors = Partial<
  Record<
    "standardFee" | "discount" | "earlyBirdEnd" | "lateFee" | "lateStart",
    ErrorKey
  >
> & { tiers: Record<string, TierErrors> };

export interface FeeDates {
  timeZone?: string;
  registrationDeadline?: string;
}

function amountError(
  amount: number | "",
  required: ErrorKey,
): ErrorKey | undefined {
  if (amount === "") return required;
  if (Number(amount) < 0) return "negative";
  const cents = toCents(amount);
  return cents > 0 && cents < MIN_PAID_FEE_CENTS ? "minimumFee" : undefined;
}

function offsetError(
  offset: number | "",
  shared: boolean,
  required: ErrorKey,
): ErrorKey | undefined {
  if (offset === "") return required;
  if (offset < 0) return "negative";
  return shared && offset === 0 ? required : undefined;
}

function lateStartError(
  deadline: string | null,
  hoursBefore: number | null,
): ErrorKey | undefined {
  if (deadline === null) return "deadlineFirst";
  if (hoursBefore === null) return "lateStartRequired";
  const { earliest, latest } = LATE_START_WINDOW_HOURS;
  return hoursBefore > earliest || hoursBefore < latest
    ? "lateStartWindow"
    : undefined;
}

function leavesTooLittle(data: FeesData, tier: FeeTier | null): boolean {
  const discount = offsetsOf(data, tier).earlyBirdDiscountCents;
  const amount = toCents(tier ? tier.amount : data.standardFee);
  return discount > 0 && amount - discount < MIN_PAID_FEE_CENTS;
}

function conditionError(tier: FeeTier): TierErrors {
  switch (tier.type) {
    case "titled_players":
      return tier.titles.length === 0 ? { titles: "titlesRequired" } : {};
    case "rating_based":
      if (tier.ratingFrom === "") return { rating: "ratingFromRequired" };
      if (tier.ratingFrom < 0) return { rating: "atLeastZero" };
      if (tier.ratingTo === "") return { rating: "ratingToRequired" };
      return tier.ratingTo < tier.ratingFrom ? { rating: "ratingOrder" } : {};
    case "age_based":
      if (tier.ageFrom === "") return { age: "ageFromRequired" };
      if (tier.ageFrom < 0) return { age: "atLeastZero" };
      if (tier.ageTo === "") return { age: "ageToRequired" };
      return tier.ageTo < tier.ageFrom ? { age: "ageOrder" } : {};
    case "nationality":
      return tier.nationality ? {} : { nationality: "nationalityRequired" };
    case "oku":
      return {};
  }
}

export function validateFees(
  data: FeesData,
  { timeZone = DEFAULT_TIME_ZONE, registrationDeadline = "" }: FeeDates = {},
): FeesErrors {
  const errors: FeesErrors = { tiers: {} };
  const set = (
    key: Exclude<keyof FeesErrors, "tiers">,
    error: ErrorKey | undefined | false,
  ) => {
    if (error) errors[key] = error;
  };
  const deadline = registrationDeadline
    ? toInstantInTimeZone(registrationDeadline, timeZone)
    : null;
  const lateStart = lateStartOf(data.late, deadline);

  set("standardFee", amountError(data.standardFee, "standardRequired"));

  if (data.earlyBird) {
    const { discount } = data.earlyBird;
    set(
      "discount",
      offsetError(discount, data.sameOffsets, "discountRequired") ??
        (leavesTooLittle(data, null) && "earlyBirdTooLow"),
    );
    const until = earlyBirdUntil(data.earlyBird, timeZone);
    set(
      "earlyBirdEnd",
      until === null
        ? "earlyBirdEndRequired"
        : deadline !== null && Date.parse(until) > Date.parse(deadline)
          ? "earlyBirdAfterDeadline"
          : lateStart !== null &&
            Date.parse(until) > Date.parse(lateStart) &&
            "earlyBirdAfterLate",
    );
  }

  if (data.late) {
    set(
      "lateFee",
      offsetError(data.late.fee, data.sameOffsets, "lateFeeRequired"),
    );
    set(
      "lateStart",
      !data.late.startedAt && lateStartError(deadline, data.late.hoursBefore),
    );
  }

  for (const tier of data.tiers) {
    const found: TierErrors = conditionError(tier);
    const amount = amountError(tier.amount, "amountRequired");
    if (amount) {
      found.amount = amount;
    } else if (leavesTooLittle(data, tier)) {
      if (data.sameOffsets) found.amount = "sharedDiscountTooHigh";
      else found.earlyBirdDiscount = "earlyBirdTooLow";
    }
    if (!data.sameOffsets) {
      if (Number(tier.earlyBirdDiscount) < 0)
        found.earlyBirdDiscount = "negative";
      if (Number(tier.lateFee) < 0) found.lateFee = "negative";
    }
    if (Object.keys(found).length > 0) errors.tiers[tier.id] = found;
  }

  return errors;
}

export function hasFeesErrors({ tiers, ...rest }: FeesErrors): boolean {
  return Object.keys(rest).length > 0 || Object.keys(tiers).length > 0;
}
