"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import type { Locale } from "@/i18n/locales";
import {
  formatCalendarDate,
  formatCalendarDateRange,
  formatInstantDateTime,
  getTodayInTimeZone,
  getTournamentDateState,
} from "@/lib/tournaments/datetime";
import { latestRescheduleStart } from "@/lib/tournaments/reschedule";
import type { ManageReschedule } from "@/services/reschedules/manage";

interface Props {
  orgId: string;
  tournamentId: string;
  status: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  hasPaidRegistration: boolean;
  cancellationPending: boolean;
  reschedule: ManageReschedule | null;
}

const inputClass =
  "font-lato bg-bg-base border-border text-text-primary focus:border-gold-bright w-full rounded-lg border px-3 py-2 text-sm focus:outline-none";

export default function RescheduleTournament({
  orgId,
  tournamentId,
  status,
  startDate,
  endDate,
  timeZone,
  hasPaidRegistration,
  cancellationPending,
  reschedule,
}: Props) {
  const t = useTranslations("OrgActions");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [newStart, setNewStart] = useState("");
  const [newEnd, setNewEnd] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const today = getTodayInTimeZone(timeZone);
  const upcoming =
    getTournamentDateState(startDate, endDate, today) === "upcoming";
  const pending = reschedule?.pending ?? null;
  const approved = reschedule?.approved ?? null;
  const canRequest =
    status === "published" &&
    upcoming &&
    hasPaidRegistration &&
    !pending &&
    !approved &&
    !cancellationPending;

  if (!canRequest && !pending && !approved) return null;

  const latest = latestRescheduleStart(startDate);
  const dates = (start: string, end: string) =>
    formatCalendarDateRange(start, end, timeZone, locale);

  function submit() {
    if (!newStart || !newEnd) {
      setError(t("rescheduleDatesRequired"));
      return;
    }
    if (!reason.trim()) {
      setError(t("rescheduleReasonRequired"));
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/organizations/${orgId}/tournaments/${tournamentId}/reschedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            start_date: newStart,
            end_date: newEnd,
            reason: reason.trim(),
          }),
        },
      );
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? t("rescheduleFailed"));
        return;
      }
      setShowForm(false);
      setReason("");
      router.refresh();
    });
  }

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-md">
          <h3 className="font-lato text-text-primary text-sm font-semibold">
            {t("rescheduleTitle")}
          </h3>
          {approved && (
            <p className="font-lato text-text-muted mt-1 text-sm">
              {new Date(approved.choice_deadline) > new Date()
                ? t("rescheduleChoiceOpen", {
                    oldDates: dates(
                      approved.old_start_date,
                      approved.old_end_date,
                    ),
                    deadline: formatInstantDateTime(
                      approved.choice_deadline,
                      timeZone,
                      locale,
                    ),
                    kept: approved.kept,
                    refunded: approved.refunded,
                    waiting: approved.waiting,
                  })
                : t("rescheduleChoiceClosed", {
                    oldDates: dates(
                      approved.old_start_date,
                      approved.old_end_date,
                    ),
                    refunded: approved.refunded,
                  })}
            </p>
          )}
          {(pending || canRequest) && (
            <p className="font-lato text-text-muted mt-1 text-sm">
              {pending
                ? t("reschedulePendingBody", {
                    dates: dates(pending.new_start_date, pending.new_end_date),
                  })
                : t("rescheduleBody")}
            </p>
          )}
        </div>

        {canRequest && !showForm && (
          <button
            type="button"
            onClick={() => {
              setShowForm(true);
              setError(null);
            }}
            disabled={isPending}
            className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim shrink-0 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {t("requestReschedule")}
          </button>
        )}
      </div>

      {canRequest && showForm && (
        <div className="bg-bg-raised border-border rounded-lg border p-4">
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
            <label className="font-lato text-text-primary text-sm font-semibold">
              {t("newStartDate")}
              <input
                type="date"
                value={newStart}
                min={today}
                max={latest}
                onChange={(e) => setNewStart(e.target.value)}
                className={`${inputClass} mt-1`}
              />
            </label>
            <label className="font-lato text-text-primary text-sm font-semibold">
              {t("newEndDate")}
              <input
                type="date"
                value={newEnd}
                min={newStart || today}
                onChange={(e) => setNewEnd(e.target.value)}
                className={`${inputClass} mt-1`}
              />
            </label>
          </div>
          <label className="font-lato text-text-primary text-sm font-semibold">
            {t("rescheduleReason")}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("rescheduleReasonPlaceholder")}
              rows={3}
              className={`${inputClass} mt-1 resize-y`}
            />
          </label>
          <p className="font-lato text-text-muted mt-2 text-xs">
            {t("rescheduleHint", {
              latest: formatCalendarDate(latest, undefined, locale),
            })}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setError(null);
              }}
              disabled={isPending}
              className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {t("neverMind")}
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={isPending}
              className="font-lato bg-gold-bright text-bg-base rounded-md px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {isPending ? t("submitting") : t("submitReschedule")}
            </button>
          </div>
        </div>
      )}

      {error && <p className="font-lato text-danger text-xs">{error}</p>}

      <div className="border-border border-t" />
    </>
  );
}
