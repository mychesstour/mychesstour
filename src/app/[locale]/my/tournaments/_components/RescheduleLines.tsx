"use client";

import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import {
  formatCalendarDateRange,
  formatInstantDateTime,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import type { PlayerRegistration } from "../types";

interface Props {
  reschedule: NonNullable<PlayerRegistration["reschedule"]>;
  timeZone: string;
}

export default function RescheduleLines({ reschedule, timeZone }: Props) {
  const t = useTranslations("MyTournaments.rescheduled");
  const locale = useLocale() as Locale;
  const zone = resolveTimeZone(timeZone);

  function outcome(): string | null {
    if (reschedule.choice === "keep") return t("choseKeep");
    if (reschedule.choice === "refund") return t("choseRefund");
    if (!reschedule.open || !reschedule.refundable || reschedule.paid_by_me) {
      return null;
    }
    return t("payerDecides", {
      deadline: formatInstantDateTime(reschedule.choice_deadline, zone, locale),
    });
  }
  const said = outcome();

  return (
    <>
      <p className="font-lato text-text-muted mt-1 text-xs">
        {t("movedFrom", {
          oldDates: formatCalendarDateRange(
            reschedule.old_start_date,
            reschedule.old_end_date,
            zone,
            locale,
          ),
        })}
      </p>
      {said && (
        <p className="font-lato text-text-secondary mt-1 text-xs">{said}</p>
      )}
    </>
  );
}
