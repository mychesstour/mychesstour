import type messages from "@/i18n/messages/en.json";
import { MIN_PAID_FEE_CENTS } from "@/lib/tournaments/entry-fees";
import type { FeesData, TierType } from "../types";

export type ErrorKey = keyof (typeof messages)["Wizard"]["fees"]["errors"];

type TierErrors = Partial<{
  amount: ErrorKey;
  validUntil: ErrorKey;
  titles: ErrorKey;
  ratingFrom: ErrorKey;
  ratingTo: ErrorKey;
  ageFrom: ErrorKey;
  ageTo: ErrorKey;
}>;

export type FeesErrors = {
  standardFee?: ErrorKey;
  tiers: Partial<Record<TierType, TierErrors>>;
};

function numAmt(v: number | ""): number {
  return v === "" ? 0 : Number(v);
}

function belowMinimum(amount: number | ""): boolean {
  const cents = Math.round(numAmt(amount) * 100);
  return cents > 0 && cents < MIN_PAID_FEE_CENTS;
}

export function validateFees(
  data: FeesData,
  deadlineDate: string = "",
): FeesErrors {
  const errors: FeesErrors = { tiers: {} };

  if (data.standardFee === "") {
    errors.standardFee = "standardRequired";
  } else if (Number(data.standardFee) < 0) {
    errors.standardFee = "negative";
  } else if (belowMinimum(data.standardFee)) {
    errors.standardFee = "minimumFee";
  }

  for (const tier of data.tiers) {
    const te: TierErrors = {};

    if (tier.amount === "") {
      te.amount = "amountRequired";
    } else if (Number(tier.amount) < 0) {
      te.amount = "negative";
    } else if (belowMinimum(tier.amount)) {
      te.amount = "minimumFee";
    } else if (
      tier.type === "early_bird" &&
      (Number(tier.amount) >= numAmt(data.standardFee) ||
        Math.round(Number(tier.amount) * 100) < MIN_PAID_FEE_CENTS)
    ) {
      te.amount = "earlyBirdBelowStandard";
    }

    if (tier.type === "early_bird") {
      if (!tier.validUntil) te.validUntil = "validUntilRequired";
      else if (deadlineDate && tier.validUntil > deadlineDate) {
        te.validUntil = "earlyBirdAfterDeadline";
      }
    } else if (tier.type === "titled_players") {
      if (tier.titles.length === 0) te.titles = "titlesRequired";
    } else if (tier.type === "rating_based") {
      if (tier.ratingFrom === "") {
        te.ratingFrom = "ratingFromRequired";
      } else if (Number(tier.ratingFrom) < 0) {
        te.ratingFrom = "atLeastZero";
      }
      if (tier.ratingTo === "") {
        te.ratingTo = "ratingToRequired";
      } else if (
        typeof tier.ratingFrom === "number" &&
        typeof tier.ratingTo === "number" &&
        tier.ratingTo < tier.ratingFrom
      ) {
        te.ratingTo = "ratingOrder";
      }
    } else if (tier.type === "age_based") {
      if (tier.ageFrom === "") {
        te.ageFrom = "ageFromRequired";
      } else if (Number(tier.ageFrom) < 0) {
        te.ageFrom = "atLeastZero";
      }
      if (tier.ageTo === "") {
        te.ageTo = "ageToRequired";
      } else if (
        typeof tier.ageFrom === "number" &&
        typeof tier.ageTo === "number" &&
        tier.ageTo < tier.ageFrom
      ) {
        te.ageTo = "ageOrder";
      }
    }

    if (Object.keys(te).length > 0) {
      errors.tiers[tier.type] = te;
    }
  }

  return errors;
}
