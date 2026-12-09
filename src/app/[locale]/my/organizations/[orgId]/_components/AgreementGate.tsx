"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useState } from "react";
import {
  ORGANIZER_AGREEMENT_HISTORY,
  ORGANIZER_AGREEMENT_VERSION,
  acceptedLegalVersionPath,
  changesSince,
} from "@/lib/reference/legal";

interface Props {
  organizationId: string;
  /** What the organization last accepted. NULL = never accepted anything. */
  agreementVersion: string | null;
}

/**
 * Blocking notice shown when an organization is not on the current Organizer
 * Agreement — either because the version was bumped or because the org predates
 * the agreement entirely.
 *
 * It lives on the dashboard because that is the organizer's first screen; when
 * the payouts page arrives it should move (or be rendered there too), since a
 * stale agreement is exactly what stops a payout.
 *
 * Only an owner (org.manage) can accept. The API enforces that; here a failure
 * simply surfaces the message, which for an admin reads as "ask your owner".
 *
 * The panel names what actually changed since the version this organization
 * accepted, taken from ORGANIZER_AGREEMENT_HISTORY. Asking someone to re-accept
 * a money-movement document without telling them what moved is how you get a
 * reflexive tick, which is worth nothing when the claw-back clause is tested.
 * An organization that skipped a version sees every version it missed.
 *
 * "What changed since" only makes sense against a version in the history. An
 * acceptance of anything older (wording from before the first version) has no
 * entry to diff against, so it gets the full summary as "What it covers", the
 * same as an organization that never accepted at all.
 */
export default function AgreementGate({
  organizationId,
  agreementVersion,
}: Props) {
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations("AgreementGate");
  const tApply = useTranslations("OrgApply");
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (agreementVersion === ORGANIZER_AGREEMENT_VERSION) return null;

  const changes = changesSince(
    ORGANIZER_AGREEMENT_HISTORY,
    agreementVersion,
    locale,
  );
  const acceptedRecordedVersion =
    agreementVersion !== null &&
    ORGANIZER_AGREEMENT_HISTORY.some(
      (entry) => entry.version === agreementVersion,
    );
  const acceptedPath = acceptedLegalVersionPath(
    "organizerAgreement",
    agreementVersion,
  );

  async function handleAccept() {
    if (submitting || !accepted) return;
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(
        `/api/v1/organizations/${organizationId}/agreement`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agreement_accepted: true }),
        },
      );

      if (!res.ok) {
        const json = await res.json();
        setError(json.error?.message ?? t("recordFailed"));
        return;
      }

      router.refresh();
    } catch {
      setError(t("networkError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-labelledby="agreement-gate-heading"
      className="border-warning/40 bg-warning/10 mb-8 rounded-md border p-5"
    >
      <h2
        id="agreement-gate-heading"
        className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide"
      >
        {agreementVersion ? t("updated") : t("accept")}
      </h2>

      <p className="font-lato text-text-secondary mb-3 text-sm">
        {t.rich("intro", {
          version: ORGANIZER_AGREEMENT_VERSION,
          strong: (chunks) => (
            <strong className="text-text-primary">{chunks}</strong>
          ),
        })}
      </p>

      {changes.length > 0 && (
        <div className="border-border bg-bg-sunken mb-4 rounded-md border p-4">
          <p className="font-lato text-text-primary mb-2 text-sm font-semibold">
            {acceptedRecordedVersion
              ? t("changedSince", { version: agreementVersion })
              : t("covers")}
          </p>
          <ul className="font-lato text-text-secondary list-disc space-y-1 pl-5 text-sm">
            {changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          {acceptedPath && agreementVersion && (
            <p className="font-lato mt-3 text-sm">
              <Link
                href={acceptedPath}
                target="_blank"
                rel="noopener noreferrer"
                className="modal-trigger-link"
              >
                {t("readAccepted", { version: agreementVersion })}
              </Link>
            </p>
          )}
        </div>
      )}

      <div className="check-row">
        <input
          id="agreement-gate"
          type="checkbox"
          className="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          aria-label={tApply("agreementAria")}
        />
        <label className="check-label" htmlFor="agreement-gate">
          {tApply.rich("agreement", {
            link: (chunks) => (
              <Link
                href="/organizer-agreement"
                target="_blank"
                rel="noopener noreferrer"
                className="modal-trigger-link"
              >
                {chunks}
              </Link>
            ),
          })}
        </label>
      </div>

      {error && (
        <p className="font-lato text-error mt-2 text-sm" role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={handleAccept}
        disabled={!accepted || submitting}
        className="btn-primary mt-4 rounded-md"
      >
        {submitting ? t("recording") : t("acceptButton")}
      </button>
    </section>
  );
}
