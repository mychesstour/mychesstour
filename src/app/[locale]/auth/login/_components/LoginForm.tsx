"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useActionState, useEffect, useState } from "react";
import { login } from "../_actions/login";
import { INITIAL_LOGIN_STATE } from "../types";
import {
  rememberSignupReturnTo,
  SIGNUP_FORM_STORAGE_KEY,
} from "@/lib/auth/signup-storage";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";

export default function LoginForm({
  successMessage,
  infoMessage,
  redirectTo,
}: {
  successMessage?: string;
  infoMessage?: string;
  redirectTo?: string;
}) {
  const router = useRouter();
  const t = useTranslations("Auth.login");
  const tField = useTranslations("Auth.fields");
  const tCommon = useTranslations("Common");
  const [state, formAction, pending] = useActionState(
    login,
    INITIAL_LOGIN_STATE,
  );
  const [showPassword, setShowPassword] = useState(false);
  const [emailValue, setEmailValue] = useState("");
  const [passwordValue, setPasswordValue] = useState("");

  // Correct password but unverified account: seed the verify step with the
  // email (so it can prefill and resend the code) and send them there. The
  // password is deliberately not stored — the verify endpoint mints the
  // session server-side without it.
  useEffect(() => {
    if (!state.needsVerification) return;
    try {
      sessionStorage.setItem(
        SIGNUP_FORM_STORAGE_KEY,
        JSON.stringify({
          email: emailValue.trim(),
        }),
      );
    } catch {
      // Ignore unavailable storage; the verify page can still resend.
    }
    // Verifying ends the detour, so carry where login was headed through it.
    if (redirectTo) rememberSignupReturnTo(redirectTo);
    router.push("/auth/signup/verify");
  }, [state, router, emailValue, redirectTo]);

  // Screen 2C — Account Locked
  if (state.locked) {
    const minutes = state.lockedSeconds
      ? Math.ceil(state.lockedSeconds / 60)
      : 15;
    return (
      <div className="auth-page">
        <div className="centered-col">
          <div className="auth-card card mx-0 my-auto max-w-100 text-center">
            <div
              className="confirm-icon confirm-icon--danger"
              aria-hidden="true"
            >
              ♙
            </div>
            <h1 className="confirm-title">{t("lockedTitle")}</h1>
            <p className="confirm-body">
              {t("lockedBody")}
              <br />
              <br />
              <strong className="font-cinzel text-gold-muted tracking-wider">
                {t("unlocksIn", { minutes })}
              </strong>
            </p>
            <div className="confirm-actions">
              <Link href="/auth/forgot-password" className="btn-primary">
                {t("resetPassword")}
              </Link>
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="btn-secondary mt-2 block text-center"
              >
                {t("contactSupport")}
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Screen 2A / 2B — Login form (clean or with errors)
  return (
    <div className="auth-page">
      <div className="centered-col">
        <div className="auth-card card card--featured">
          <div className="auth-card-header">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{t("heading")}</h1>
            <p className="auth-subheading">{t("subheading")}</p>
            <hr className="divider-gold" />
          </div>

          {successMessage && (
            <div className="success-banner" role="status">
              <span className="mt-px shrink-0 text-sm" aria-hidden="true">
                ✓
              </span>
              <p className="success-text">{successMessage}</p>
            </div>
          )}

          {infoMessage && (
            <div className="info-banner" role="status">
              <span className="mt-px shrink-0 text-sm" aria-hidden="true">
                ℹ
              </span>
              <p className="info-text">{infoMessage}</p>
            </div>
          )}

          {state.error && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm" aria-hidden="true">
                ⚠
              </span>
              <p id="login-error" className="error-text">
                {state.error}
                {state.attemptsRemaining !== null &&
                  state.attemptsRemaining > 0 && (
                    <>
                      {" "}
                      {t.rich("attemptsRemaining", {
                        count: state.attemptsRemaining,
                        strong: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </>
                  )}
              </p>
            </div>
          )}

          <form action={formAction}>
            {redirectTo && (
              <input type="hidden" name="redirectTo" value={redirectTo} />
            )}
            {/* Email */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="email">
                  {tField("email")}
                </label>
              </div>
              <input
                id="email"
                name="email"
                className="input"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                required
                aria-invalid={!!state.error}
                aria-describedby={state.error ? "login-error" : undefined}
                value={emailValue}
                onChange={(e) => setEmailValue(e.target.value)}
              />
            </div>

            {/* Password */}
            <div className="form-group mb-1">
              <div className="label-row">
                <label className="input-label" htmlFor="password">
                  {tField("password")}
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="password"
                  name="password"
                  className={`input input--icon${state.error ? " input-error" : ""}`}
                  type={showPassword ? "text" : "password"}
                  placeholder={t("passwordPlaceholder")}
                  autoComplete="current-password"
                  required
                  aria-invalid={!!state.error}
                  aria-describedby={state.error ? "login-error" : undefined}
                  value={passwordValue}
                  onChange={(e) => setPasswordValue(e.target.value)}
                />
                <button
                  type="button"
                  className="eye-btn"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={
                    showPassword
                      ? tCommon("hidePassword")
                      : tCommon("showPassword")
                  }
                >
                  <span
                    className={showPassword ? "eye-off-icon" : "eye-icon"}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>

            {/* Remember me + Forgot password */}
            <div className="remember-forgot-row">
              <div className="check-row mb-0 items-center">
                <input
                  id="keepSignedIn"
                  name="keepSignedIn"
                  type="checkbox"
                  className="checkbox"
                />
                <label
                  htmlFor="keepSignedIn"
                  className="check-label m-auto text-xs"
                >
                  {t("keepSignedIn")}
                </label>
              </div>
              <Link href="/auth/forgot-password" className="forgot-link">
                {t("forgot")}
              </Link>
            </div>

            <button
              type="submit"
              className="btn-primary"
              disabled={pending}
              aria-disabled={pending}
            >
              {pending ? t("submitting") : t("submit")}
            </button>
          </form>

          <p className="auth-footer mt-lg">
            {t("newHere")}{" "}
            <Link href="/auth/signup">{t("createAccount")}</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
