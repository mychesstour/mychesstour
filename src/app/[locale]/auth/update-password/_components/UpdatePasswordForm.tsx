"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import PasswordRequirements, {
  PasswordStrength,
} from "@/components/PasswordRequirements";
import {
  checkPasswordRequirements,
  getPasswordStrength,
} from "@/services/auth/auth-validation";
import { updatePassword } from "../_actions/updatePassword";
import { INITIAL_UPDATE_PASSWORD_STATE } from "../types";

export default function UpdatePasswordForm() {
  const t = useTranslations("Auth.updatePassword");
  const tField = useTranslations("Auth.fields");
  const tCommon = useTranslations("Common");
  const [state, formAction, pending] = useActionState(
    updatePassword,
    INITIAL_UPDATE_PASSWORD_STATE,
  );
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [password, setPassword] = useState("");

  const passwordReqs = checkPasswordRequirements(password);
  const passwordStrength = getPasswordStrength(password);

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

          {state.error && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm" aria-hidden="true">
                ⚠
              </span>
              <p className="error-text">{state.error}</p>
            </div>
          )}

          <form action={formAction}>
            {/* New password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="password">
                  {t("newPassword")}
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="password"
                  name="password"
                  className={`input input--icon${state.fieldErrors.password ? " input-error" : ""}`}
                  type={showPassword ? "text" : "password"}
                  placeholder={t("placeholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  aria-invalid={!!state.fieldErrors.password}
                  aria-describedby="password-requirements"
                  required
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

              <PasswordStrength met={passwordStrength} />

              <PasswordRequirements
                id="password-requirements"
                requirements={passwordReqs}
                error={!!state.fieldErrors.password}
              />

              {state.fieldErrors.password && (
                <p className="input-hint error">{state.fieldErrors.password}</p>
              )}
            </div>

            {/* Confirm password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="confirmPassword">
                  {tField("confirmPassword")}
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="confirmPassword"
                  name="confirmPassword"
                  className={`input input--icon${state.fieldErrors.confirmPassword ? " input-error" : ""}`}
                  type={showConfirm ? "text" : "password"}
                  placeholder={t("confirmPlaceholder")}
                  autoComplete="new-password"
                  required
                />
                <button
                  type="button"
                  className="eye-btn"
                  onClick={() => setShowConfirm((v) => !v)}
                  aria-label={
                    showConfirm
                      ? tCommon("hidePassword")
                      : tCommon("showPassword")
                  }
                >
                  <span
                    className={showConfirm ? "eye-off-icon" : "eye-icon"}
                    aria-hidden="true"
                  />
                </button>
              </div>
              {state.fieldErrors.confirmPassword && (
                <p className="input-hint error">
                  {state.fieldErrors.confirmPassword}
                </p>
              )}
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
        </div>
      </div>
    </div>
  );
}
