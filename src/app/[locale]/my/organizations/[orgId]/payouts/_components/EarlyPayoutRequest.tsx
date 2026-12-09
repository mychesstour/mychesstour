"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useId, useState, useTransition } from "react";
import { EARLY_PAYOUT_MAX_PCT, MIN_PAYOUT_CENTS } from "@/services/payouts/constants";
import { formatRinggit } from "@/services/payouts/format";

const MAX_REASON_LENGTH = 1000;

/**
 * The early payout panel on a tournament's payout card: how much could be asked
 * for now and, for an owner, the form to ask. The amount checks here are a
 * convenience so a typo never reaches the server; request_early_payout is the
 * guard.
 */
export default function EarlyPayoutRequest({
  orgId,
  tournamentId,
  capCents,
  requestsUsed,
  blocked,
  canRequest,
}: {
  orgId: string;
  tournamentId: string;
  capCents: number;
  requestsUsed: number;
  /** Why nothing can be requested now, in words; null when something can. */
  blocked: string | null;
  canRequest: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("OrgPayouts.earlyRequest");
  const locale = useLocale();
  const ids = useId();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const trimmed = amount.trim();
  const cents = trimmed === "" ? null : Math.round(Number(trimmed) * 100);
  let amountError: string | null = null;
  if (cents !== null) {
    if (!Number.isSafeInteger(cents) || cents <= 0) {
      amountError = t("amountInvalid");
    } else if (cents > capCents) {
      amountError = t("overCap", { cap: formatRinggit(capCents, locale) });
    } else if (cents < MIN_PAYOUT_CENTS) {
      amountError = t("belowMinimum", {
        min: formatRinggit(MIN_PAYOUT_CENTS, locale),
      });
    }
  }
  const canSubmit =
    cents !== null && amountError === null && reason.trim() !== "" && !isPending;

  function submit() {
    if (!canSubmit || cents === null) return;
    setError(null);
    startTransition(async () => {
      const res = await fetch(`/api/v1/organizations/${orgId}/payouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tournament_id: tournamentId,
          amount_cents: cents,
          reason: reason.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error?.message ?? t("failed"));
        return;
      }
      setOpen(false);
      setAmount("");
      setReason("");
      setMessage(t("requested"));
      router.refresh();
    });
  }

  return (
    <div className="border-border flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-lato text-text-secondary text-xs">
          {blocked === null
            ? t.rich("upTo", {
                used: requestsUsed,
                cap: formatRinggit(capCents, locale),
                strong: (chunks) => (
                  <strong className="text-text-primary">{chunks}</strong>
                ),
              })
            : t("used", { used: requestsUsed })}
        </p>
        {canRequest && blocked === null && !open && (
          <button
            type="button"
            onClick={() => {
              setOpen(true);
              setMessage(null);
            }}
            className="font-lato text-gold-bright text-xs font-semibold hover:underline"
          >
            {t("request")}
          </button>
        )}
      </div>

      {blocked !== null && (
        <p className="font-lato text-text-muted text-xs">{blocked}</p>
      )}
      {blocked === null && !canRequest && (
        <p className="font-lato text-text-muted text-xs">
          {t("ownerOnly")}
        </p>
      )}

      {open && (
        <div className="flex flex-col gap-2">
          <p className="font-lato text-text-muted text-xs">
            {t("explain", { pct: EARLY_PAYOUT_MAX_PCT })}
          </p>
          <label htmlFor={`${ids}-amount`} className="font-lato text-text-secondary text-xs">
            {t("amount")}
          </label>
          <input
            id={`${ids}-amount`}
            type="number"
            inputMode="decimal"
            min={MIN_PAYOUT_CENTS / 100}
            max={capCents / 100}
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={(capCents / 100).toFixed(2)}
            aria-invalid={amountError !== null}
            aria-describedby={amountError ? `${ids}-amount-error` : undefined}
            className="font-lato bg-bg-base border-border text-text-primary placeholder:text-text-muted focus:border-gold-bright w-40 rounded-lg border px-3 py-2 text-sm focus:outline-none"
          />
          {amountError && (
            <p id={`${ids}-amount-error`} role="alert" className="font-lato text-danger text-xs">
              {amountError}
            </p>
          )}
          <label htmlFor={`${ids}-reason`} className="font-lato text-text-secondary text-xs">
            {t("whatFor")}
          </label>
          <textarea
            id={`${ids}-reason`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={MAX_REASON_LENGTH}
            rows={2}
            placeholder={t("reasonPlaceholder")}
            className="font-lato bg-bg-base border-border text-text-primary placeholder:text-text-muted focus:border-gold-bright resize-vertical rounded-lg border px-3 py-2 text-sm focus:outline-none"
          />
          {error && (
            <p role="alert" className="font-lato text-danger text-xs">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              disabled={isPending}
              className="font-lato bg-bg-raised border-border text-text-primary hover:border-gold-dim rounded-md border px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-50"
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={!canSubmit}
              className="btn-primary rounded-md text-xs disabled:opacity-50"
            >
              {isPending ? t("requesting") : t("send")}
            </button>
          </div>
        </div>
      )}

      {message && (
        <p role="status" className="font-lato text-success text-xs">
          {message}
        </p>
      )}
    </div>
  );
}
