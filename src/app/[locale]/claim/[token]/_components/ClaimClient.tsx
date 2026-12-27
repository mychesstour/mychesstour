"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import PasswordRequirements from "@/components/PasswordRequirements";
import { useRef, useState } from "react";
import { checkPasswordRequirements } from "@/services/auth/auth-validation";
import type { AccountClaimState } from "@/services/guardianship/account-claims";

export interface ClaimSummary {
  state: AccountClaimState;
  targetEmail: string;
  playerFirstName: string;
  guardianName: string;
}

interface Props {
  token: string;
  claim: ClaimSummary | null;
  loadFailed: boolean;
}

function Card({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-page">
      <div className="centered-col">
        <div className="auth-card card card--featured">
          <div className="auth-card-header">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{heading}</h1>
            <hr className="divider-gold" />
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <p className="font-lato text-text-secondary mb-4 text-center text-sm leading-relaxed">
      {children}
    </p>
  );
}

export default function ClaimClient({ token, claim, loadFailed }: Props) {
  const t = useTranslations("Claim");
  const tField = useTranslations("Auth.fields");
  const tCommon = useTranslations("Common");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  if (loadFailed) {
    return (
      <Card heading={tCommon("errorTitle")}>
        <Message>{t("loadFailed")}</Message>
      </Card>
    );
  }

  if (!claim) {
    return (
      <Card heading={t("notFoundTitle")}>
        <Message>{t("notFound")}</Message>
      </Card>
    );
  }

  if (done || claim.state === "accepted") {
    return (
      <Card heading={done ? t("readyTitle") : t("alreadyTitle")}>
        <Message>
          {t.rich(done ? "ready" : "already", {
            email: claim.targetEmail,
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </Message>
        <Link href="/auth/login" className="btn-primary">
          {t("signIn")}
        </Link>
      </Card>
    );
  }

  if (claim.state === "expired") {
    return (
      <Card heading={t("expiredTitle")}>
        <Message>{t("expired", { guardian: claim.guardianName })}</Message>
      </Card>
    );
  }

  if (claim.state === "closed") {
    return (
      <Card heading={t("closedTitle")}>
        <Message>{t("closed", { guardian: claim.guardianName })}</Message>
      </Card>
    );
  }

  const requirements = checkPasswordRequirements(password);
  const passwordOk = Object.values(requirements).every(Boolean);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const problem = !passwordOk
      ? t("passwordNotMet")
      : password !== confirm
        ? t("mismatch")
        : !agreed
          ? t("acceptTerms")
          : null;
    if (problem) {
      setError(problem);
      errorRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/account-claims/${token}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, accept_terms: true }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error?.message ?? tCommon("somethingWentWrong"));
        errorRef.current?.focus();
        return;
      }
      setDone(true);
    } catch {
      setError(tCommon("networkError"));
      errorRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card heading={t("heading")}>
      <Message>
        {t.rich("intro", {
          player: claim.playerFirstName,
          guardian: claim.guardianName,
          email: claim.targetEmail,
          strong: (chunks) => <strong>{chunks}</strong>,
        })}
      </Message>
      <div className="info-banner">
        <p className="info-text">
          {t("keep", { guardian: claim.guardianName })}
        </p>
      </div>

      <div ref={errorRef} tabIndex={-1} className="outline-none">
        {error && (
          <div className="error-banner" role="alert">
            <p className="error-text">{error}</p>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          <div className="label-row">
            <label className="input-label" htmlFor="claim-password">
              {tField("password")}
            </label>
          </div>
          <div className="input-wrap">
            <input
              id="claim-password"
              className="input input--icon"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              aria-describedby="claim-password-requirements"
              required
            />
            <button
              type="button"
              className="eye-btn"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={
                showPassword ? tCommon("hidePassword") : tCommon("showPassword")
              }
            >
              <span
                className={showPassword ? "eye-off-icon" : "eye-icon"}
                aria-hidden="true"
              />
            </button>
          </div>
          <PasswordRequirements
            id="claim-password-requirements"
            requirements={requirements}
          />
        </div>

        <div className="form-group">
          <div className="label-row">
            <label className="input-label" htmlFor="claim-confirm">
              {tField("confirmPassword")}
            </label>
          </div>
          <input
            id="claim-confirm"
            className="input"
            type={showPassword ? "text" : "password"}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            required
          />
        </div>

        <div className="check-row">
          <input
            id="claim-terms"
            type="checkbox"
            className="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <label className="check-label" htmlFor="claim-terms">
            {t.rich("terms", {
              terms: (chunks) => (
                <Link href="/terms" target="_blank">
                  {chunks}
                </Link>
              ),
              privacy: (chunks) => (
                <Link href="/privacy" target="_blank">
                  {chunks}
                </Link>
              ),
            })}
          </label>
        </div>

        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? t("submitting") : t("submit")}
        </button>
      </form>
    </Card>
  );
}
