import { useLocale, useTranslations } from "next-intl";
import { countryName } from "@/lib/reference/countries";
import {
  entryFeePeriod,
  type EntryFee,
  type EntryFeeConditions,
  type EntryFeeTier,
} from "@/lib/tournaments/entry-fees";
import {
  formatInstantDate,
  formatInstantDateTime,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { formatRm, feeTierName } from "../utils";

export interface FeeDescriber {
  label: (tier: EntryFeeTier) => string;
  conditions: (fee: EntryFeeConditions) => string[];
  periodNotes: (fee: EntryFee, now: Date) => string[];
}

export function useFeeDescriber(timezone: string): FeeDescriber {
  const t = useTranslations("Chess");
  const locale = useLocale();
  const timeZone = resolveTimeZone(timezone);

  function ageCondition(min: number | null, max: number | null) {
    if (min !== null && max !== null) {
      return t("ageRange", { min, max: max - 1 });
    }
    if (min !== null) return t("ageMin", { min });
    return max !== null ? t("ageMax", { max }) : null;
  }

  function ratingCondition(min: number | null, max: number | null) {
    if (min !== null && max !== null) return t("ratingRange", { min, max });
    if (min !== null) return t("ratingMin", { min });
    return max !== null ? t("ratingMax", { max }) : null;
  }

  return {
    label: (tier) =>
      tier === "standard" ? t("standardFee") : feeTierName(tier),
    conditions: (fee) =>
      [
        ageCondition(fee.min_age, fee.max_age),
        ratingCondition(fee.min_rating, fee.max_rating),
        fee.titles?.join(", ") ?? null,
        countryName(fee.nationality),
      ].filter((part): part is string => !!part),
    periodNotes: (fee, now) => {
      const notes: string[] = [];
      const period = entryFeePeriod(fee, now);
      if (period === "early_bird" && fee.early_bird_until !== null) {
        notes.push(
          t("earlyBirdUntil", {
            date: formatInstantDate(fee.early_bird_until, timeZone, { locale }),
            amount: formatRm(fee.amount_cents, locale),
          }),
        );
      }
      if (period === "late") {
        notes.push(
          t("lateFeeIncluded", {
            amount: formatRm(fee.late_fee_cents ?? 0, locale),
          }),
        );
      } else if (fee.late_from !== null) {
        notes.push(
          t("lateFeeFrom", {
            date: formatInstantDateTime(fee.late_from, timeZone, locale),
            amount: formatRm(
              fee.amount_cents + (fee.late_fee_cents ?? 0),
              locale,
            ),
          }),
        );
      }
      return notes;
    },
  };
}
