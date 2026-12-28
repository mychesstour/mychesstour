"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/services/supabase/client";
import type { OkuStatus } from "@/app/[locale]/profile/types";
import type { ConsentBasis } from "@/lib/reference/legal";
import SensitiveDataConsent, {
  useRecordSensitiveDataConsent,
} from "@/components/SensitiveDataConsent";

const ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";
const MAX_BYTES = 5 * 1024 * 1024; // 5MB

interface Props {
  playerId: string;
  status: OkuStatus;
  rejectionReason: string | null;
  prizeConsent: boolean;
  dependent?: OkuDependent;
  onStatusChange?: (status: OkuStatus) => void;
}

export interface OkuDependent {
  firstName: string;
  basis: ConsentBasis;
}

type CopyKey =
  | "chooseFile"
  | "tickConsent"
  | "verified"
  | "pending"
  | "rejectedFallback"
  | "intro"
  | "withdrawWarning"
  | "keep"
  | "withdrawLink"
  | "renewIntro"
  | "fileLabel";

function useCopy(dependent: OkuDependent | undefined) {
  const tSelf = useTranslations("Oku.self");
  const tDependent = useTranslations("Oku.dependent");
  return (key: CopyKey) =>
    dependent ? tDependent(key, { name: dependent.firstName }) : tSelf(key);
}

// OKU verification lives outside the main profile edit form because it's an
// upload-then-admin-review flow, not a self-set field. Uploading sends the card
// to the private oku-documents bucket, then records the path server-side and
// moves the player to "pending".
//
// The card is health data, so it needs the player's separate consent (#451):
// a checkbox that must be ticked before submitting, recorded server-side
// BEFORE the upload, because the bucket refuses a card without it. Once a card
// is on file the player can withdraw that consent, which deletes the card and
// resets their status.
export default function OkuVerificationCard({
  playerId,
  status: initialStatus,
  rejectionReason,
  prizeConsent,
  dependent,
  onStatusChange,
}: Props) {
  const t = useTranslations("Oku");
  const copy = useCopy(dependent);
  const recordSensitiveDataConsent = useRecordSensitiveDataConsent();
  const apiBase = dependent
    ? `/api/v1/me/dependents/${playerId}`
    : "/api/v1/profile";
  const [status, setStatus] = useState<OkuStatus>(initialStatus);
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consented, setConsented] = useState(false);
  const [confirmingWithdraw, setConfirmingWithdraw] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [consentIsCurrent, setConsentIsCurrent] = useState(prizeConsent);
  const [renewed, setRenewed] = useState(false);

  async function handleRenew() {
    setSubmitting(true);
    setError(null);
    const consentError = await recordSensitiveDataConsent(
      "health",
      `${apiBase}/consents`,
    );
    setSubmitting(false);
    if (consentError) {
      setError(consentError);
      return;
    }
    setConsented(false);
    setConsentIsCurrent(true);
    setRenewed(true);
  }

  async function handleSubmit() {
    if (!file) {
      setError(copy("chooseFile"));
      return;
    }
    if (!consented) {
      setError(copy("tickConsent"));
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(t("fileTooBig"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const consentError = await recordSensitiveDataConsent(
        "health",
        `${apiBase}/consents`,
      );
      if (consentError) {
        setError(consentError);
        return;
      }

      const supabase = createClient();
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "bin";
      const path = `players/${playerId}/oku/${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from("oku-documents")
        .upload(path, file, { upsert: true });
      if (uploadError) {
        setError(t("uploadFailed"));
        return;
      }

      const res = await fetch(`${apiBase}/oku`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document_path: path }),
      });
      if (!res.ok) {
        const json = await res.json();
        setError(json.error?.message ?? t("submitFailed"));
        return;
      }
      setFile(null);
      setConsented(false);
      setConsentIsCurrent(true);
      setStatus("pending");
      onStatusChange?.("pending");
    } catch {
      setError(t("networkError"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWithdraw() {
    setWithdrawing(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/oku`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setError(json?.error?.message ?? t("withdrawFailed"));
        return;
      }
      setConfirmingWithdraw(false);
      setRenewed(false);
      setStatus("none");
      onStatusChange?.("none");
    } catch {
      setError(t("networkError"));
    } finally {
      setWithdrawing(false);
    }
  }

  const showUploader = status === "none" || status === "rejected";
  // A card is on file in every state but "none".
  const canWithdraw = status !== "none";
  const askAgain =
    !consentIsCurrent && (status === "verified" || status === "pending");

  const Wrapper = dependent ? "section" : "div";

  return (
    <Wrapper
      className={dependent ? "border-border mt-4 border-t pt-4" : "card p-6"}
      aria-labelledby={dependent ? `oku-${playerId}-heading` : undefined}
    >
      {dependent ? (
        <h4
          id={`oku-${playerId}-heading`}
          className="font-cinzel text-text-secondary mb-3 text-sm font-semibold tracking-wider"
        >
          {t("heading")}
        </h4>
      ) : (
        <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
          {t("heading")}
        </h2>
      )}

      {status === "verified" && (
        <p className="font-lato text-sm text-emerald-400">{copy("verified")}</p>
      )}

      {status === "pending" && (
        <p className="font-lato text-text-secondary text-sm">
          {copy("pending")}
        </p>
      )}

      {status === "rejected" && (
        <div className="border-danger-border bg-danger-bg mb-4 rounded-md border px-4 py-3">
          <p className="font-cinzel text-danger mb-1 text-xs font-semibold tracking-widest uppercase">
            {t("rejected")}
          </p>
          <p className="font-lato text-text-secondary text-sm">
            {rejectionReason || copy("rejectedFallback")}
          </p>
        </div>
      )}

      {showUploader && (
        <div className="flex flex-col gap-3">
          {status === "none" && (
            <p className="font-lato text-text-muted text-sm">{copy("intro")}</p>
          )}
          <input
            type="file"
            accept={ACCEPT}
            aria-label={copy("fileLabel")}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
            }}
            className="font-lato text-text-secondary text-sm"
          />
          <SensitiveDataConsent
            category="health"
            id={dependent ? `oku-consent-${playerId}` : undefined}
            basis={dependent?.basis}
            checked={consented}
            disabled={submitting}
            onChange={(checked) => {
              setConsented(checked);
              setError(null);
            }}
          />
          {error && !confirmingWithdraw && (
            <p className="font-lato text-sm text-red-400">{error}</p>
          )}
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || !file || !consented}
            className="btn-primary w-fit rounded-md"
          >
            {submitting ? t("submitting") : t("submit")}
          </button>
        </div>
      )}

      {askAgain && (
        <div className="border-border mt-4 flex flex-col gap-3 border-t pt-4">
          <p className="font-lato text-text-secondary text-sm">
            {copy("renewIntro")}
          </p>
          <SensitiveDataConsent
            category="health"
            id={dependent ? `oku-consent-${playerId}` : undefined}
            basis={dependent?.basis}
            checked={consented}
            disabled={submitting}
            onChange={(checked) => {
              setConsented(checked);
              setError(null);
            }}
          />
          {error && !confirmingWithdraw && (
            <p className="font-lato text-sm text-red-400" role="alert">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={handleRenew}
            disabled={submitting || !consented}
            className="btn-primary w-fit rounded-md"
          >
            {submitting ? t("submitting") : t("renew")}
          </button>
        </div>
      )}
      {renewed && (
        <p className="font-lato text-success mt-4 text-sm" role="status">
          {t("renewed")}
        </p>
      )}

      {canWithdraw && (
        <div className="border-border mt-4 border-t pt-4">
          {confirmingWithdraw ? (
            <div className="flex flex-col gap-3">
              <p className="font-lato text-text-secondary text-sm">
                {copy("withdrawWarning")}
              </p>
              {error && (
                <p className="font-lato text-sm text-red-400">{error}</p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  className="btn-secondary w-fit rounded-md"
                  onClick={() => {
                    setConfirmingWithdraw(false);
                    setError(null);
                  }}
                  disabled={withdrawing}
                >
                  {copy("keep")}
                </button>
                <button
                  type="button"
                  className="btn-primary w-fit rounded-md"
                  onClick={handleWithdraw}
                  disabled={withdrawing}
                >
                  {withdrawing ? t("withdrawing") : t("withdraw")}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="font-lato text-text-muted hover:text-text-secondary text-sm underline"
              onClick={() => {
                setConfirmingWithdraw(true);
                setError(null);
              }}
            >
              {copy("withdrawLink")}
            </button>
          )}
        </div>
      )}
    </Wrapper>
  );
}
