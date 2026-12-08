"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  checkPasswordRequirements,
  getPasswordStrength,
  isRegistrationFormSubmittable,
  validateRegistrationForm,
  type RegistrationErrors,
} from "@/services/auth/auth-validation";
import PasswordRequirements, {
  PasswordStrength,
} from "@/components/PasswordRequirements";
import StepTracker from "./StepTracker";
import { useSignUpForm } from "./SignUpContext";
import TermsModal from "./TermsModal";
import PrivacyModal from "./PrivacyModal";

const FIELD_ORDER: (keyof RegistrationErrors)[] = [
  "firstName",
  "lastName",
  "dateOfBirth",
  "email",
  "password",
  "confirmPassword",
  "terms",
];


export default function SignUpForm() {
  const { form, setForm } = useSignUpForm();
  const router = useRouter();
  const t = useTranslations("Auth.signup");
  const tField = useTranslations("Auth.fields");
  const tValidation = useTranslations("Validation");
  const tCommon = useTranslations("Common");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errors, setErrors] = useState<RegistrationErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);

  const passwordReqs = checkPasswordRequirements(form.password);
  const passwordStrength = getPasswordStrength(form.password);

  const submittable = isRegistrationFormSubmittable(form);

  const describedBy = (...ids: (string | false | undefined)[]) =>
    ids.filter(Boolean).join(" ") || undefined;

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitted(true);
    setSubmitError(null);
    const { errors: validationErrors, isValid } =
      validateRegistrationForm(form);
    setErrors(validationErrors);
    if (!isValid) {
      const firstInvalid = FIELD_ORDER.find((field) => validationErrors[field]);
      if (firstInvalid) document.getElementById(firstInvalid)?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/v1/auth/signup/create-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.email,
          password: form.password,
          firstName: form.firstName,
          lastName: form.lastName,
          // The consent itself has to reach the server — the version it is
          // recorded against comes from the server's own constant, not from here.
          termsAccepted: form.termsAccepted,
          dateOfBirth: form.dateOfBirth,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitError(data.error?.message ?? tCommon("somethingWentWrong"));
        return;
      }
      router.push("/auth/signup/verify");
    } catch {
      setSubmitError(tCommon("networkError"));
    } finally {
      setIsSubmitting(false);
    }
  }

  const hasErrors = submitted && Object.keys(errors).length > 0;

  return (
    <div className="auth-page">
      <div className="centered-col">
        <div className="auth-card card card--featured">
          <StepTracker
            steps={[
              { label: t("stepAccount"), state: "current" },
              { label: t("stepVerify"), state: "pending" },
            ]}
          />

          <div className="auth-card-header">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{t("heading")}</h1>
            <hr className="divider-gold" />
          </div>

          {hasErrors && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm">&#9888;</span>
              <p className="error-text">{t("fixErrors")}</p>
            </div>
          )}

          {submitError && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm">&#9888;</span>
              <p className="error-text">{submitError}</p>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate>
            {/* Name row */}
            <div className="input-row">
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="firstName">
                    {tField("firstName")}
                  </label>
                  <button
                    type="button"
                    className="help-icon"
                    aria-label={t("firstNameHelpLabel")}
                    aria-describedby="firstName-help"
                  >
                    ?
                    <span
                      id="firstName-help"
                      className="tooltip"
                      role="tooltip"
                    >
                      {t("firstNameHelp")}
                    </span>
                  </button>
                </div>
                <input
                  id="firstName"
                  className={`input${errors.firstName ? " input-error" : ""}`}
                  type="text"
                  placeholder="Ahmad"
                  value={form.firstName}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, firstName: e.target.value }))
                  }
                  autoComplete="given-name"
                  aria-invalid={!!errors.firstName}
                  aria-describedby={describedBy(
                    errors.firstName && "firstName-error",
                    "firstName-help",
                  )}
                />
                {errors.firstName && (
                  <p id="firstName-error" className="input-hint error">
                    {tValidation(errors.firstName)}
                  </p>
                )}
              </div>

              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="lastName">
                    {tField("lastName")}
                  </label>
                  <button
                    type="button"
                    className="help-icon"
                    aria-label={t("lastNameHelpLabel")}
                    aria-describedby="lastName-help"
                  >
                    ?
                    <span id="lastName-help" className="tooltip" role="tooltip">
                      {t("lastNameHelp")}
                    </span>
                  </button>
                </div>
                <input
                  id="lastName"
                  className={`input${errors.lastName ? " input-error" : ""}`}
                  type="text"
                  placeholder="Razif"
                  value={form.lastName}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, lastName: e.target.value }))
                  }
                  autoComplete="family-name"
                  aria-invalid={!!errors.lastName}
                  aria-describedby={describedBy(
                    errors.lastName && "lastName-error",
                    "lastName-help",
                  )}
                />
                {errors.lastName && (
                  <p id="lastName-error" className="input-hint error">
                    {tValidation(errors.lastName)}
                  </p>
                )}
              </div>
            </div>
            <p className="input-hint -mt-2 mb-4">
              {t("nameUnsure")}{" "}
              <Link
                href="/name-guide"
                target="_blank"
                rel="noopener noreferrer"
                className="text-gold-muted hover:text-gold-bright underline"
              >
                {t("seeExamples")}
                <ExternalLink
                  aria-hidden="true"
                  className="ml-0.5 inline size-3 align-[-1px]"
                />
                <span className="sr-only"> {tCommon("opensInNewTab")}</span>
              </Link>
            </p>

            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="dateOfBirth">
                  {tField("dateOfBirth")}
                </label>
              </div>
              <input
                id="dateOfBirth"
                className={`input${errors.dateOfBirth ? " input-error" : ""}`}
                type="date"
                value={form.dateOfBirth}
                onChange={(e) =>
                  setForm((f) => ({ ...f, dateOfBirth: e.target.value }))
                }
                autoComplete="bday"
                aria-invalid={!!errors.dateOfBirth}
                aria-describedby={
                  errors.dateOfBirth ? "dateOfBirth-error" : undefined
                }
              />
              {errors.dateOfBirth && (
                <p id="dateOfBirth-error" className="input-hint error">
                  {tValidation(errors.dateOfBirth)}
                </p>
              )}
            </div>

            {/* Email */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="email">
                  {tField("email")}
                </label>
              </div>
              <input
                id="email"
                className={`input${errors.email ? " input-error" : ""}`}
                type="email"
                placeholder="you@example.com"
                value={form.email}
                onChange={(e) =>
                  setForm((f) => ({ ...f, email: e.target.value }))
                }
                autoComplete="email"
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? "email-error" : undefined}
              />
              {errors.email && (
                <p id="email-error" className="input-hint error">
                  {tValidation(errors.email)}
                </p>
              )}
            </div>

            {/* Password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="password">
                  {tField("password")}
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="password"
                  className={`input input--icon${errors.password ? " input-error" : ""}`}
                  type={showPassword ? "text" : "password"}
                  placeholder={t("passwordPlaceholder")}
                  value={form.password}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, password: e.target.value }))
                  }
                  autoComplete="new-password"
                  aria-invalid={!!errors.password}
                  aria-describedby={describedBy(
                    errors.password && "password-error",
                    "password-requirements",
                  )}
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

              {errors.password && (
                <p id="password-error" className="input-hint error">
                  {tValidation(errors.password)}
                </p>
              )}

              <PasswordRequirements
                id="password-requirements"
                requirements={passwordReqs}
                error={submitted && !!errors.password}
              />
            </div>

            {/* Confirm Password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="confirmPassword">
                  {tField("confirmPassword")}
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="confirmPassword"
                  className={`input input--icon${errors.confirmPassword ? " input-error" : ""}`}
                  type={showConfirmPassword ? "text" : "password"}
                  placeholder={t("confirmPlaceholder")}
                  value={form.confirmPassword}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, confirmPassword: e.target.value }))
                  }
                  autoComplete="new-password"
                  aria-invalid={!!errors.confirmPassword}
                  aria-describedby={
                    errors.confirmPassword ? "confirmPassword-error" : undefined
                  }
                />
                <button
                  type="button"
                  className="eye-btn"
                  onClick={() => setShowConfirmPassword((v) => !v)}
                  aria-label={
                    showConfirmPassword
                      ? tField("hideConfirmPassword")
                      : tField("showConfirmPassword")
                  }
                >
                  <span
                    className={
                      showConfirmPassword ? "eye-off-icon" : "eye-icon"
                    }
                    aria-hidden="true"
                  />
                </button>
              </div>
              {errors.confirmPassword && (
                <p id="confirmPassword-error" className="input-hint error">
                  {tValidation(errors.confirmPassword)}
                </p>
              )}
            </div>

            {/* Terms */}
            <div className="check-row">
              <input
                id="terms"
                type="checkbox"
                className="checkbox"
                checked={form.termsAccepted}
                onChange={(e) =>
                  setForm((f) => ({ ...f, termsAccepted: e.target.checked }))
                }
                aria-label={t("termsAria")}
                aria-invalid={!!errors.terms}
                aria-describedby={errors.terms ? "terms-error" : undefined}
              />
              <label
                className={`check-label ${errors.terms ? "" : "mb-2"}`}
                htmlFor="terms"
              >
                {t.rich("termsLabel", {
                  terms: (chunks) => (
                    <button
                      type="button"
                      className="modal-trigger-link"
                      onClick={() => setShowTermsModal(true)}
                    >
                      {chunks}
                    </button>
                  ),
                  privacy: (chunks) => (
                    <button
                      type="button"
                      className="modal-trigger-link"
                      onClick={() => setShowPrivacyModal(true)}
                    >
                      {chunks}
                    </button>
                  ),
                })}
              </label>
            </div>
            {errors.terms && (
              <p id="terms-error" className="input-hint error mb-2">
                {tValidation(errors.terms)}
              </p>
            )}

            <button
              type="submit"
              className="btn-primary"
              disabled={isSubmitting || (submitted && !submittable)}
              aria-disabled={isSubmitting || (submitted && !submittable)}
            >
              {isSubmitting ? t("submitting") : t("submit")}
            </button>
          </form>

          <div className="divider-text">{t("haveAccount")}</div>
          <p className="auth-footer">
            <Link href="/auth/login">{t("signInInstead")}</Link>
          </p>
        </div>
      </div>

      {showTermsModal && (
        <TermsModal onClose={() => setShowTermsModal(false)} />
      )}
      {showPrivacyModal && (
        <PrivacyModal onClose={() => setShowPrivacyModal(false)} />
      )}
    </div>
  );
}
