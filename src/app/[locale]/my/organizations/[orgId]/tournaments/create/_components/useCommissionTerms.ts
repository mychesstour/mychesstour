import { useLocale, useTranslations } from "next-intl";
import { formatRate } from "@/lib/commission/rate";
import { formatRinggit } from "@/services/payouts/format";
import type { CommissionTerms } from "@/lib/commission/terms";
import { formatInstantDate } from "@/lib/tournaments/datetime";

export function useCommissionTerms(): (terms: CommissionTerms) => string[] {
  const t = useTranslations("Wizard.commission");
  const locale = useLocale();
  return (terms) => {
    const rate = formatRate(terms.rate);
    const minimum =
      terms.minCents > 0
        ? [t("minimum", { min: formatRinggit(terms.minCents, locale) })]
        : [];
    if (terms.fixed) return [t("fixed", { rate }), ...minimum];
    const lines = [...minimum, t("fixedOnPublish")];
    if (terms.next) {
      lines.unshift(
        t("changing", {
          rate,
          next:
            terms.next.minCents === terms.minCents
              ? formatRate(terms.next.rate)
              : t("withMinimum", {
                  rate: formatRate(terms.next.rate),
                  min: formatRinggit(terms.next.minCents, locale),
                }),
          from: formatInstantDate(terms.next.effectiveAt, "Asia/Kuala_Lumpur", {
            withZone: false,
            locale,
          }),
        }),
      );
    }
    return lines;
  };
}
