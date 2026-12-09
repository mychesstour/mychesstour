import { useLocale, useTranslations } from "next-intl";
import { formatRate } from "@/lib/commission/rate";
import type { CommissionTerms } from "@/lib/commission/terms";
import { formatInstantDate } from "@/lib/tournaments/datetime";

export function useCommissionTerms(): (terms: CommissionTerms) => string[] {
  const t = useTranslations("Wizard.commission");
  const locale = useLocale();
  return (terms) => {
    const rate = formatRate(terms.rate);
    if (terms.fixed) return [t("fixed", { rate })];
    const lines = [t("fixedOnPublish")];
    if (terms.next) {
      lines.unshift(
        t("changing", {
          rate,
          next: formatRate(terms.next.rate),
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
