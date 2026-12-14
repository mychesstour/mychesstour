"use client";

import { useRouter } from "@/i18n/navigation";
import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { getTournamentDateState } from "@/app/[locale]/tournaments/utils";
import {
  formatInstantDate,
  getTodayInTimeZone,
} from "@/lib/tournaments/datetime";
import { registrationStatus as computeRegistrationStatus } from "@/lib/tournaments/registration-status";
import type { ManageReschedule } from "@/services/reschedules/manage";
import RescheduleTournament from "./RescheduleTournament";

interface Props {
  orgId: string;
  tournamentId: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  /** The venue's timezone — the zone the tournament's dates are read in. */
  timeZone: string;
  registrationClosedAt: string | null;
  registrationDeadline: string | null;
  cancellationPending: boolean;
  reschedule?: ManageReschedule | null;
  hasPaidRegistration?: boolean;
}

// Which actions apply depends on the stored status. Guard here, before any
// hooks mount, so cancelled tournaments render nothing (and static renders
// without a router context don't invoke the router hook).
export default function TournamentActions(props: Props) {
  if (props.status === "draft") return <DraftActions {...props} />;
  // A tournament waiting for its prize pool is published but unlisted: it can
  // be cancelled (a sponsor who never pays), but has no registration to close.
  if (props.status !== "published" && props.status !== "pending_funding") {
    return null;
  }
  return <PublishedActions {...props} />;
}

/**
 * The readable reasons behind a failed response. The publish route answers a
 * not-ready draft with `{ error: { message, details } }`, where `details` lists
 * every missing field — worth showing whole so the organizer can fix them all
 * in one pass through the edit wizard.
 */
async function errorLinesFrom(res: Response, fallback: string) {
  try {
    const json = (await res.json()) as {
      error?: { message?: string; details?: string[] };
    };
    const details = json.error?.details;
    if (details && details.length > 0) return details;
    return [json.error?.message ?? fallback];
  } catch {
    return [fallback];
  }
}

// A draft is invisible to players until it is published. Publishing from here
// saves the organizer a trip through the wizard when the draft is already
// complete; when it isn't, the publish route's validation says what's missing.
function DraftActions({ orgId, tournamentId }: Props) {
  const t = useTranslations("OrgActions");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  // Only a 422 means the draft itself is incomplete; a 403 (role, unapproved
  // org) or 409 is not something the edit wizard can fix.
  const [incomplete, setIncomplete] = useState(false);

  function publish() {
    setErrors([]);
    startTransition(async () => {
      const res = await fetch(
        `/api/v1/organizations/${orgId}/tournaments/${tournamentId}/publish`,
        { method: "POST" },
      );
      if (!res.ok) {
        setIncomplete(res.status === 422);
        setErrors(await errorLinesFrom(res, t("publishFailed")));
        setConfirmPublish(false);
        return;
      }
      setConfirmPublish(false);
      router.refresh();
    });
  }

  return (
    <div className="mt-10">
      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        {t("heading")}
      </h2>

      <div className="border-border flex flex-col gap-4 rounded-lg border px-5 py-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-md">
            <h3 className="font-lato text-text-primary text-sm font-semibold">
              {t("publishTitle")}
            </h3>
            <p className="font-lato text-text-muted mt-1 text-sm">
              {t("publishBody")}
            </p>
          </div>

          {!confirmPublish && (
            <button
              type="button"
              onClick={() => {
                setConfirmPublish(true);
                setErrors([]);
              }}
              disabled={isPending}
              className="font-cinzel text-bg-base shrink-0 cursor-pointer rounded-md border-0 px-5 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                background:
                  "linear-gradient(135deg, var(--color-gold-bright), var(--color-gold-deep))",
              }}
            >
              {t("publish")}
            </button>
          )}
        </div>

        {confirmPublish && (
          <div className="bg-warning/10 border-warning/20 rounded-lg border p-4">
            <p className="font-lato text-text-primary text-sm">
              {t.rich("publishConfirm", {
                strong: (chunks) => <strong>{chunks}</strong>,
              })}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmPublish(false)}
                disabled={isPending}
                className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {t("notYet")}
              </button>
              <button
                type="button"
                onClick={publish}
                disabled={isPending}
                className="font-lato bg-success/15 text-success border-success/30 hover:bg-success/25 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {isPending ? t("publishing") : t("yesPublish")}
              </button>
            </div>
          </div>
        )}

        {errors.length > 0 && (
          <div role="alert" className="font-lato text-danger text-xs">
            <p className="font-semibold">
              {incomplete ? t("notReady") : t("couldNotPublish")}
            </p>
            <ul className="mt-1 list-disc pl-5">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            {incomplete && (
              <p className="text-text-muted mt-2">{t("useEdit")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PublishedActions({
  status,
  orgId,
  tournamentId,
  startDate,
  endDate,
  timeZone,
  registrationClosedAt,
  registrationDeadline,
  cancellationPending,
  reschedule = null,
  hasPaidRegistration = false,
}: Props) {
  const t = useTranslations("OrgActions");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmClose, setConfirmClose] = useState(false);
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  // registrationClosedAt is the effective close time (the deadline by default,
  // earlier if closed early). A closed-early row is always already past, so
  // isClosed alone gates the "Close Registration" action.
  const { isClosed: registrationClosed, closedEarly } = registrationDeadline
    ? computeRegistrationStatus(registrationClosedAt, registrationDeadline)
    : { isClosed: false, closedEarly: false };

  // Cancellation only makes sense before a tournament starts. Once it's ongoing
  // or completed (both still `published` in the DB — those states are purely
  // date-derived), hide the action. The server enforces the same rule.
  const cancellable =
    getTournamentDateState(startDate, endDate, getTodayInTimeZone(timeZone)) ===
    "upcoming";

  const base = `/api/v1/organizations/${orgId}/tournaments/${tournamentId}`;

  function closeRegistration() {
    setError(null);
    startTransition(async () => {
      const res = await fetch(`${base}/close-registration`, { method: "POST" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? t("closeFailed"));
        return;
      }
      setConfirmClose(false);
      router.refresh();
    });
  }

  function requestCancellation() {
    if (!cancelReason.trim()) {
      setError(t("reasonRequired"));
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await fetch(`${base}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error?.message ?? t("cancelFailed"));
        return;
      }
      setShowCancelForm(false);
      setCancelReason("");
      router.refresh();
    });
  }

  return (
    <div className="mt-10">
      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        {t("heading")}
      </h2>

      <div className="border-danger/25 flex flex-col gap-6 rounded-lg border px-5 py-5">
        {/* Close registration: nothing to close while unlisted. */}
        {status === "published" && (
          <>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="max-w-md">
                <h3 className="font-lato text-text-primary text-sm font-semibold">
                  {t("closeTitle")}
                </h3>
                <p className="font-lato text-text-muted mt-1 text-sm">
                  {closedEarly && registrationClosedAt
                    ? t("closedEarly", {
                        date: formatInstantDate(
                          registrationClosedAt,
                          timeZone,
                          {
                            locale,
                          },
                        ),
                      })
                    : registrationClosed
                      ? t("closedAtDeadline")
                      : t("closeBody")}
                </p>
              </div>

              {!registrationClosed && !confirmClose && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClose(true);
                    setError(null);
                  }}
                  disabled={isPending}
                  className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim shrink-0 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  {t("closeRegistration")}
                </button>
              )}
            </div>

            {confirmClose && !registrationClosed && (
              <div className="bg-warning/10 border-warning/20 rounded-lg border p-4">
                <p className="font-lato text-text-primary text-sm">
                  {t.rich("closeConfirm", {
                    strong: (chunks) => <strong>{chunks}</strong>,
                  })}
                </p>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmClose(false);
                      setError(null);
                    }}
                    disabled={isPending}
                    className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    {t("keepOpen")}
                  </button>
                  <button
                    type="button"
                    onClick={closeRegistration}
                    disabled={isPending}
                    className="font-lato bg-warning/20 text-warning border-warning/30 hover:bg-warning/30 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    {isPending ? t("closing") : t("yesClose")}
                  </button>
                </div>
              </div>
            )}

            <div className="border-border border-t" />
          </>
        )}

        {startDate && endDate && (
          <RescheduleTournament
            orgId={orgId}
            tournamentId={tournamentId}
            status={status}
            startDate={startDate}
            endDate={endDate}
            timeZone={timeZone}
            hasPaidRegistration={hasPaidRegistration}
            cancellationPending={cancellationPending}
            reschedule={reschedule}
          />
        )}

        {/* Cancel tournament */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-md">
            <h3 className="font-lato text-text-primary text-sm font-semibold">
              {t("cancelTitle")}
            </h3>
            <p className="font-lato text-text-muted mt-1 text-sm">
              {cancellationPending
                ? t("cancelPendingBody")
                : !cancellable
                  ? t("notCancellable")
                  : t("cancelBody")}
            </p>
          </div>

          {!cancellationPending && !showCancelForm && cancellable && (
            <button
              type="button"
              onClick={() => {
                setShowCancelForm(true);
                setError(null);
              }}
              disabled={isPending}
              className="font-lato bg-danger/10 text-danger border-danger/20 hover:bg-danger/20 shrink-0 rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {t("requestCancellation")}
            </button>
          )}
        </div>

        {cancellationPending && (
          <div className="bg-warning/10 border-warning/20 rounded-lg border px-4 py-3">
            <p className="font-lato text-warning text-sm font-semibold">
              {t("cancelPending")}
            </p>
          </div>
        )}

        {showCancelForm && !cancellationPending && (
          <div className="bg-danger/10 border-danger/20 rounded-lg border p-4">
            <p className="font-lato text-text-primary mb-1 text-sm font-semibold">
              {t("reason")}
            </p>
            <p className="font-lato text-text-muted mb-3 text-xs">
              {t("reasonHint")}
            </p>
            <textarea
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder={t("reasonPlaceholder")}
              rows={3}
              className="font-lato bg-bg-base border-border text-text-primary placeholder:text-text-muted focus:border-danger mb-3 w-full resize-y rounded-lg border px-3 py-2 text-sm focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCancelForm(false);
                  setCancelReason("");
                  setError(null);
                }}
                disabled={isPending}
                className="font-lato bg-bg-base border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                {t("neverMind")}
              </button>
              <button
                type="button"
                onClick={requestCancellation}
                disabled={isPending}
                className="font-lato bg-danger hover:bg-danger/80 rounded-md px-4 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-50"
              >
                {isPending ? t("submitting") : t("submitCancellation")}
              </button>
            </div>
          </div>
        )}

        {error && <p className="font-lato text-danger text-xs">{error}</p>}
      </div>
    </div>
  );
}
