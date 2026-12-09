import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toTitleCase } from "@/app/[locale]/tournaments/utils";
import { formatInstantDate, resolveTimeZone } from "@/lib/tournaments/datetime";
import type { TierDescriber } from "../_lib/tiers";

export function useTierDescriber(timezone: string): TierDescriber {
  const t = useTranslations("Register.tier");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  return useMemo(
    () => ({
      label: (type) =>
        type === "standard" ? tChess("standardFee") : toTitleCase(type),
      subtitle: (tier) => {
        const parts: string[] = [];
        if (tier.valid_until)
          parts.push(
            t("until", {
              date: formatInstantDate(
                tier.valid_until,
                resolveTimeZone(timezone),
                { locale },
              ),
            }),
          );
        if (tier.age_min != null && tier.age_max != null)
          parts.push(t("ageRange", { min: tier.age_min, max: tier.age_max }));
        else if (tier.age_min != null)
          parts.push(t("ageMin", { min: tier.age_min }));
        else if (tier.age_max != null)
          parts.push(t("ageMax", { max: tier.age_max }));
        if (tier.rating_min != null && tier.rating_max != null)
          parts.push(
            t("ratingRange", { min: tier.rating_min, max: tier.rating_max }),
          );
        else if (tier.rating_min != null)
          parts.push(t("ratingMin", { min: tier.rating_min }));
        else if (tier.rating_max != null)
          parts.push(t("ratingMax", { max: tier.rating_max }));
        if (tier.gender === "female") parts.push(t("femaleOnly"));
        if (tier.oku) parts.push("OKU");
        if (tier.titles?.length) parts.push(tier.titles.join(", "));
        return parts.length > 0 ? parts.join(" · ") : null;
      },
    }),
    [t, tChess, locale, timezone],
  );
}
