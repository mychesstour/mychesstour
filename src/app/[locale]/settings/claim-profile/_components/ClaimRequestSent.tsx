"use client";

import { useLocale, useTranslations } from "next-intl";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { formatInstantDate } from "@/lib/tournaments/datetime";

export default function ClaimRequestSent({
  requestedAt,
}: {
  requestedAt: string;
}) {
  const t = useTranslations("ClaimProfile");
  const locale = useLocale();
  return (
    <div className="font-lato text-text-secondary mb-4 text-sm">
      <p className="text-text-primary mb-1">
        {t("sentOn", {
          date: formatInstantDate(requestedAt, undefined, {
            withZone: false,
            locale,
          }),
        })}
      </p>
      <p>{t("receivedBody", { email: SUPPORT_EMAIL })}</p>
    </div>
  );
}
