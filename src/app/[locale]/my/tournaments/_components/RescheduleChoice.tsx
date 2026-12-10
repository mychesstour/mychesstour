"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import type { Locale } from "@/i18n/locales";
import type { RescheduleChoice as Choice } from "@/lib/tournaments/reschedule";
import {
  formatCalendarDateRange,
  formatInstantDateTime,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import type { PlayerRegistration } from "../types";

type Reschedule = NonNullable<PlayerRegistration["reschedule"]>;

interface Props {
  registrationId: string;
  reschedule: Reschedule;
  timeZone: string;
}

export function RescheduleMovedLine({
  reschedule,
  timeZone,
}: Omit<Props, "registrationId">) {
  const t = useTranslations("MyTournaments.rescheduled");
  const locale = useLocale() as Locale;
  const zone = resolveTimeZone(timeZone);
  return (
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
  );
}

export default function RescheduleChoice({
  registrationId,
  reschedule,
  timeZone,
}: Props) {
  const t = useTranslations("MyTournaments.rescheduled");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const zone = resolveTimeZone(timeZone);
  const deadline = formatInstantDateTime(
    reschedule.choice_deadline,
    zone,
    locale,
  );
  const oldDates = formatCalendarDateRange(
    reschedule.old_start_date,
    reschedule.old_end_date,
    zone,
    locale,
  );
  const newDates = formatCalendarDateRange(
    reschedule.new_start_date,
    reschedule.new_end_date,
    zone,
    locale,
  );

  function choose(choice: Choice) {
    setError(null);
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/me/registrations/${registrationId}/reschedule-choice`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        },
      );
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? t("failed"));
        return;
      }
      setConfirmRefund(false);
      router.refresh();
    });
  }

  const buttonBase =
    "font-lato rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50";

  return (
    <div
      className="bg-warning/10 border-warning/20 rounded-lg border px-5 py-4"
      role="region"
      aria-label={t("title", { dates: newDates })}
    >
      <p className="font-lato text-text-primary text-sm font-semibold">
        {t("title", { dates: newDates })}
      </p>
      <p className="font-lato text-text-muted mt-1 text-sm">
        {reschedule.choice === "keep"
          ? t("kept", { deadline })
          : t("body", { oldDates, deadline })}
      </p>

      {confirmRefund ? (
        <div className="mt-3">
          <p className="font-lato text-text-primary text-sm">
            {t("confirmRefund")}
          </p>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmRefund(false)}
              disabled={isPending}
              className={`${buttonBase} bg-bg-raised border-border text-text-primary hover:border-gold-dim`}
            >
              {t("back")}
            </button>
            <button
              type="button"
              onClick={() => choose("refund")}
              disabled={isPending}
              className={`${buttonBase} bg-danger/10 text-danger border-danger/20 hover:bg-danger/20`}
            >
              {isPending ? t("saving") : t("confirmRefundYes")}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {reschedule.choice !== "keep" && (
            <button
              type="button"
              onClick={() => choose("keep")}
              disabled={isPending}
              className={`${buttonBase} bg-success/15 text-success border-success/30 hover:bg-success/25`}
            >
              {isPending ? t("saving") : t("keep")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirmRefund(true);
            }}
            disabled={isPending}
            className={`${buttonBase} bg-bg-raised border-border text-text-primary hover:border-gold-dim`}
          >
            {t("refund")}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="font-lato text-danger mt-2 text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
