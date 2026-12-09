"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useActionState } from "react";
import { forgotPassword } from "../_actions/forgotPassword";
import { INITIAL_FORGOT_PASSWORD_STATE } from "../types";

export default function ForgotPasswordForm({
  initialError = null,
}: {
  initialError?: string | null;
}) {
  const t = useTranslations("Auth.forgot");
  const tField = useTranslations("Auth.fields");
  const [state, formAction, pending] = useActionState(
    forgotPassword,
    INITIAL_FORGOT_PASSWORD_STATE,
  );

  // Surface the action error if present, otherwise fall back to an error
  // passed via the URL (e.g. an expired link redirected here by the callback).
  const errorMessage = state.error ?? initialError;

  // Success screen
  if (state.submitted) {
    return (
      <div className="auth-page">
        <div className="centered-col">
          <div className="auth-card card card--featured text-center">
            <div
              className="text-gold-bright mb-4 text-3xl"
              role="img"
              aria-label={t("sentLabel")}
            >
              ♖
            </div>
            <h1 className="auth-heading mb-2">{t("checkEmail")}</h1>
            <p className="auth-subheading mb-10">{t("sentBody")}</p>
            <Link href="/auth/login" className="btn-primary">
              {t("backToSignIn")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Default form screen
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

          {errorMessage && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm" aria-hidden="true">
                ⚠
              </span>
              <p className="error-text">{errorMessage}</p>
            </div>
          )}

          <form action={formAction}>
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
              />
              <p className="input-hint">{t("hint")}</p>
            </div>

            <button
              type="submit"
              className="btn-primary mt-4"
              disabled={pending}
              aria-disabled={pending}
            >
              {pending ? t("submitting") : t("submit")}
            </button>
          </form>

          <p className="auth-footer mt-lg">
            <Link href="/auth/login">{t("backLink")}</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
