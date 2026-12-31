"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import type { Locale } from "@/i18n/locales";
import { FORM_ERROR, useShowFirstError } from "@/lib/forms/first-error";
import { joinNames } from "@/lib/text/join-names";
import type { RescheduleChoice } from "@/lib/tournaments/reschedule";
import {
  formatCalendarDateRange,
  formatInstantDateTime,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { formatRinggit } from "@/services/payouts/format";
import type {
  PlayerChoice,
  RescheduleForm as Form,
} from "@/services/reschedules/choices";

const BUTTON =
  "font-lato rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50";
const NOTHING_TO_REFUND = {
  free: "free",
  refunded: "alreadyRefunded",
  charged_back: "chargedBack",
} as const;

const OPTIONS: RescheduleChoice[] = ["keep", "refund"];

export default function RescheduleForm({ form }: { form: Form }) {
  const t = useTranslations("MyTournaments.rescheduled");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();
  const [choices, setChoices] = useState<Record<string, RescheduleChoice>>({});
  const [step, setStep] = useState<"choose" | "confirm">("choose");
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const zone = resolveTimeZone(form.timezone);
  const newDates = formatCalendarDateRange(
    form.new_start_date,
    form.new_end_date,
    zone,
    locale,
  );
  const title = t("title", {
    tournament: form.tournament_name,
    dates: newDates,
  });
  const choosable = form.players.filter((p) => p.refund === "available");
  const chosen = (choice: RescheduleChoice) =>
    choosable.filter((p) => choices[p.registration_id] === choice);
  const refunded = chosen("refund");
  const total = formatRinggit(
    refunded.reduce((sum, p) => sum + p.refundable_cents, 0),
    locale,
  );
  const names = (players: Form["players"]) =>
    joinNames(
      players.map((p) => p.name ?? t("player")),
      locale,
    );

  function review(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (choosable.some((p) => !choices[p.registration_id])) {
      setAttempted(true);
      showFirstError();
      return;
    }
    setStep("confirm");
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const body: { choices: PlayerChoice[] } = {
        choices: choosable.map((p) => ({
          registration_id: p.registration_id,
          choice: choices[p.registration_id],
        })),
      };
      try {
        const res = await fetch(
          `/api/v1/me/checkouts/${form.checkout_attempt_id}/reschedule-choices`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          setError(json.error?.message ?? t("failed"));
          return;
        }
      } catch {
        setError(t("failed"));
        return;
      }
      router.refresh();
    });
  }

  return (
    <section
      className="bg-warning/10 border-warning/20 rounded-lg border px-5 py-4"
      aria-label={title}
    >
      <h2 className="font-lato text-text-primary text-sm font-semibold">
        {title}
      </h2>

      {step === "choose" ? (
        <form ref={formRef} onSubmit={review} noValidate>
          <p className="font-lato text-text-muted mt-1 text-sm">
            {t("body", {
              oldDates: formatCalendarDateRange(
                form.old_start_date,
                form.old_end_date,
                zone,
                locale,
              ),
              deadline: formatInstantDateTime(
                form.choice_deadline,
                zone,
                locale,
              ),
            })}
          </p>

          {form.players.map((player) => {
            const id = player.registration_id;
            const missing = attempted && !choices[id];
            if (player.refund !== "available") {
              return (
                <div key={id} className="border-border mt-3 border-t pt-3">
                  <p className="font-lato text-text-primary text-sm font-semibold">
                    {player.name ?? t("player")}
                  </p>
                  <p className="font-lato text-text-muted mt-1 text-sm">
                    {t(NOTHING_TO_REFUND[player.refund])}
                  </p>
                </div>
              );
            }
            return (
              <fieldset key={id} className="border-border mt-3 border-t pt-3">
                <legend className="font-lato text-text-primary float-left mb-1 w-full text-sm font-semibold">
                  {player.name ?? t("player")}
                </legend>
                <div className="clear-both flex flex-wrap gap-x-6 gap-y-2">
                  {OPTIONS.map((option) => (
                    <label
                      key={option}
                      className="font-lato text-text-primary flex cursor-pointer items-center gap-2 text-sm"
                    >
                      <input
                        type="radio"
                        name={`reschedule-${id}`}
                        value={option}
                        checked={choices[id] === option}
                        onChange={() =>
                          setChoices((c) => ({ ...c, [id]: option }))
                        }
                      />
                      {option === "keep"
                        ? t("keep")
                        : t("refund", {
                            amount: formatRinggit(
                              player.refundable_cents,
                              locale,
                            ),
                          })}
                    </label>
                  ))}
                </div>
                {missing && (
                  <p
                    {...FORM_ERROR}
                    role="alert"
                    className="font-lato text-danger mt-1 text-xs outline-none"
                  >
                    {t("missing")}
                  </p>
                )}
              </fieldset>
            );
          })}

          <div className="border-border mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <p
              className="font-lato text-text-primary text-sm font-semibold"
              aria-live="polite"
            >
              {t("total", { amount: total })}
            </p>
            <button
              type="submit"
              className={`${BUTTON} bg-gold-ghost border-gold-dim text-gold-bright hover:border-gold-bright`}
            >
              {t("review")}
            </button>
          </div>
        </form>
      ) : (
        <div className="font-lato text-text-primary mt-2 text-sm" role="status">
          <h3 className="font-semibold">{t("confirmTitle")}</h3>
          {chosen("keep").length > 0 && (
            <p className="mt-1">
              {t("confirmKeep", { names: names(chosen("keep")) })}
            </p>
          )}
          {refunded.length > 0 ? (
            <>
              <p className="mt-1">
                {t("confirmRefund", { names: names(refunded) })}
              </p>
              <p className="mt-1">{t("total", { amount: total })}</p>
            </>
          ) : (
            <p className="mt-1">{t("confirmNoRefund")}</p>
          )}
          <p className="mt-2 font-semibold">{t("confirmFinal")}</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setStep("choose")}
              disabled={isPending}
              className={`${BUTTON} bg-bg-raised border-border text-text-primary hover:border-gold-dim`}
            >
              {t("back")}
            </button>
            <button
              type="button"
              onClick={save}
              disabled={isPending}
              className={`${BUTTON} bg-gold-ghost border-gold-dim text-gold-bright hover:border-gold-bright`}
            >
              {isPending ? t("saving") : t("confirmYes")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="font-lato text-danger mt-2 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
