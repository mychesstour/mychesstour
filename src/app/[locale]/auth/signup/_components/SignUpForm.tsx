"use client";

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

const PASSWORD_REQUIREMENTS: {
  key: keyof ReturnType<typeof checkPasswordRequirements>;
  label: string;
}[] = [
  { key: "minLength", label: "8+ characters" },
  { key: "hasUppercase", label: "1 uppercase letter" },
  { key: "hasNumber", label: "1 number" },
  { key: "hasLowercase", label: "1 lowercase letter" },
  { key: "hasSymbol", label: "1 symbol (!@#$…)" },
];

export default function SignUpForm() {
  const { form, setForm } = useSignUpForm();
  const router = useRouter();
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
  const strengthPercent = (passwordStrength / 5) * 100;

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
        setSubmitError(
          data.error?.message ?? "Something went wrong. Please try again.",
        );
        return;
      }
      router.push("/auth/signup/verify");
    } catch {
      setSubmitError("Network error. Please try again.");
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
              { label: "Account", state: "current" },
              { label: "Verify", state: "pending" },
            ]}
          />

          <div className="auth-card-header">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">Create Account</h1>
            <p className="auth-subheading">
              Join Malaysia&apos;s premier competitive chess circuit
            </p>
            <hr className="divider-gold" />
          </div>

          {hasErrors && (
            <div className="error-banner" role="alert">
              <span className="mt-px shrink-0 text-sm">&#9888;</span>
              <p className="error-text">
                Please correct the errors below before continuing.
              </p>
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
                    First Name
                  </label>
                  <button
                    type="button"
                    className="help-icon"
                    aria-label="First name help"
                    aria-describedby="firstName-help"
                  >
                    ?
                    <span
                      id="firstName-help"
                      className="tooltip"
                      role="tooltip"
                    >
                      Your own name, as it appears on your IC or passport. It
                      goes on your tournament entries and FIDE records.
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
                    {errors.firstName}
                  </p>
                )}
              </div>

              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="lastName">
                    Last Name
                  </label>
                  <button
                    type="button"
                    className="help-icon"
                    aria-label="Last name help"
                    aria-describedby="lastName-help"
                  >
                    ?
                    <span id="lastName-help" className="tooltip" role="tooltip">
                      Your surname, or your father&apos;s name without bin,
                      binti, a/l, a/p or anak, as on your IC or passport.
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
                    {errors.lastName}
                  </p>
                )}
              </div>
            </div>
            <p className="input-hint -mt-2 mb-4">
              Not sure which part of your name goes where?{" "}
              <Link
                href="/name-guide"
                target="_blank"
                rel="noopener noreferrer"
                className="text-gold-muted hover:text-gold-bright underline"
              >
                See examples
                <ExternalLink
                  aria-hidden="true"
                  className="ml-0.5 inline size-3 align-[-1px]"
                />
                <span className="sr-only"> (opens in a new tab)</span>
              </Link>
            </p>

            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="dateOfBirth">
                  Date of Birth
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
                  {errors.dateOfBirth}
                </p>
              )}
            </div>

            {/* Email */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="email">
                  Email Address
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
                  {errors.email}
                </p>
              )}
            </div>

            {/* Password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="password">
                  Password
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="password"
                  className={`input input--icon${errors.password ? " input-error" : ""}`}
                  type={showPassword ? "text" : "password"}
                  placeholder="Create a password"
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
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  <span
                    className={showPassword ? "eye-off-icon" : "eye-icon"}
                    aria-hidden="true"
                  />
                </button>
              </div>

              {/* Strength bar */}
              <div
                className="strength-bar"
                role="meter"
                aria-label="Password strength"
                aria-valuenow={passwordStrength}
                aria-valuemin={0}
                aria-valuemax={5}
                aria-valuetext={`${passwordStrength} of 5 requirements met`}
              >
                <div
                  className="strength-fill"
                  style={{ width: `${strengthPercent}%` }}
                />
              </div>

              {errors.password && (
                <p id="password-error" className="input-hint error">
                  {errors.password}
                </p>
              )}

              {/* Requirements */}
              <div
                id="password-requirements"
                className={`pw-requirements${submitted && errors.password ? " pw-requirements--error" : ""}`}
              >
                <p className="pw-req-title">Password must contain</p>
                <ul className="pw-req-grid">
                  {PASSWORD_REQUIREMENTS.map(({ key, label }) => (
                    <li
                      key={key}
                      className={`pw-req${passwordReqs[key] ? " pw-req--met" : ""}`}
                    >
                      <div className="pw-req-dot" aria-hidden="true" />
                      {label}
                      <span className="sr-only">
                        {passwordReqs[key] ? " (met)" : " (not met)"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Confirm Password */}
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="confirmPassword">
                  Confirm Password
                </label>
              </div>
              <div className="input-wrap">
                <input
                  id="confirmPassword"
                  className={`input input--icon${errors.confirmPassword ? " input-error" : ""}`}
                  type={showConfirmPassword ? "text" : "password"}
                  placeholder="Repeat password"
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
                      ? "Hide confirm password"
                      : "Show confirm password"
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
                  {errors.confirmPassword}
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
                aria-label="I agree to the Terms of Service and Privacy Policy"
                aria-invalid={!!errors.terms}
                aria-describedby={errors.terms ? "terms-error" : undefined}
              />
              <label
                className={`check-label ${errors.terms ? "" : "mb-2"}`}
                htmlFor="terms"
              >
                I agree to the{" "}
                <button
                  type="button"
                  className="modal-trigger-link"
                  onClick={() => setShowTermsModal(true)}
                >
                  Terms of Service
                </button>{" "}
                and{" "}
                <button
                  type="button"
                  className="modal-trigger-link"
                  onClick={() => setShowPrivacyModal(true)}
                >
                  Privacy Policy
                </button>
              </label>
            </div>
            {errors.terms && (
              <p id="terms-error" className="input-hint error mb-2">
                {errors.terms}
              </p>
            )}

            <button
              type="submit"
              className="btn-primary"
              disabled={isSubmitting || (submitted && !submittable)}
              aria-disabled={isSubmitting || (submitted && !submittable)}
            >
              {isSubmitting ? "Creating account…" : "Create Account"}
            </button>
          </form>

          <div className="divider-text">Already have an account?</div>
          <p className="auth-footer">
            <Link href="/auth/login">Sign in instead</Link>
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
