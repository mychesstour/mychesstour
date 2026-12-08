"use client";

import { Link, useRouter } from "@/i18n/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import StepTracker from "./StepTracker";
import { useSignUpForm } from "./SignUpContext";
import { takeSignupReturnTo } from "@/lib/auth/signup-storage";
import { isUnlocalizedPath } from "@/i18n/paths";

const CODE_LENGTH = 6;
const CODE_EXPIRY_SECONDS = 15 * 60; // 15 minutes
// Keep the resend cooldown in lockstep with the code lifetime: resend unlocks
// exactly when the current code expires, so there's never a window where the
// code is dead but a new one can't be requested.
const RESEND_COOLDOWN_SECONDS = 15 * 60; // 15 minutes

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export default function VerifyForm() {
  const { form, clearForm } = useSignUpForm();
  const router = useRouter();
  const email = form.email;
  const [code, setCode] = useState("");
  const [timeLeft, setTimeLeft] = useState(CODE_EXPIRY_SECONDS);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [isResending, setIsResending] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const expiryRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cooldownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Code expiry countdown
  useEffect(() => {
    expiryRef.current = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(expiryRef.current!);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      if (expiryRef.current) clearInterval(expiryRef.current);
    };
  }, []);

  // Cooldown countdown — restarts whenever cooldownLeft is seeded
  const startCooldown = useCallback(() => {
    if (cooldownRef.current) clearInterval(cooldownRef.current);
    setCooldownLeft(RESEND_COOLDOWN_SECONDS);
    cooldownRef.current = setInterval(() => {
      setCooldownLeft((prev) => {
        if (prev <= 1) {
          clearInterval(cooldownRef.current!);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  useEffect(() => {
    return () => {
      if (cooldownRef.current) clearInterval(cooldownRef.current);
    };
  }, []);

  async function submitCode(value: string) {
    setVerifyError(null);
    setIsVerifying(true);
    try {
      const res = await fetch("/api/v1/auth/signup/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          code: value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyError(
          data.error?.message ?? "Verification failed. Please try again.",
        );
        return;
      }
      // Onboarding is done — clear the in-progress signup state and drop the
      // user into the app (or back where they started, e.g. an invitation).
      // Profile details are completed later in /settings.
      clearForm();
      const returnTo = takeSignupReturnTo() ?? "/";
      if (isUnlocalizedPath(returnTo)) {
        window.location.assign(returnTo);
        return;
      }
      router.push(returnTo);
      router.refresh();
    } catch {
      setVerifyError("Network error. Please try again.");
    } finally {
      setIsVerifying(false);
    }
  }

  function handleCodeChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, CODE_LENGTH);
    setCode(value);
    setVerifyError(null);
    if (value.length === CODE_LENGTH) {
      submitCode(value);
    }
  }

  async function handleResend() {
    if (cooldownLeft > 0 || isResending) return;

    setIsResending(true);
    setResendNotice(null);
    try {
      await fetch("/api/v1/auth/signup/request-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    } finally {
      setIsResending(false);
    }

    // Reset code expiry timer
    if (expiryRef.current) clearInterval(expiryRef.current);
    setTimeLeft(CODE_EXPIRY_SECONDS);
    expiryRef.current = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(expiryRef.current!);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    startCooldown();
    setResendNotice(`We sent a new code to ${email}.`);
  }

  const expired = timeLeft === 0;
  const canResend = cooldownLeft === 0 && !isResending;
  const canVerify = code.length === CODE_LENGTH && !expired && !isVerifying;

  return (
    <div className="auth-page">
      <div className="centered-col">
        <div className="auth-card card card--featured">
          <StepTracker
            steps={[
              { label: "Account", state: "done" },
              { label: "Verify", state: "current" },
            ]}
          />

          <div className="auth-card-header">
            <div className="text-3xl" role="img" aria-label="Email">
              &#128236;
            </div>
            <h1 className="auth-heading">Check Your Email</h1>
            <p className="auth-subheading">
              We sent a 6-character code to
              <br />
              <strong className="text-gold-muted">{email}</strong>
            </p>
            <hr className="divider-gold" />
          </div>

          <div className="form-group">
            <div className="label-row">
              <label className="input-label" htmlFor="verificationCode">
                Verification Code
              </label>
            </div>
            <input
              id="verificationCode"
              className="input font-cinzel text-center text-xl tracking-wide"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              placeholder="_ _ _ _ _ _"
              value={code}
              onChange={handleCodeChange}
              maxLength={CODE_LENGTH}
              autoComplete="one-time-code"
              aria-invalid={!!verifyError}
              aria-describedby={
                verifyError ? "code-error code-expiry" : "code-expiry"
              }
            />
            <p id="code-expiry" className="input-hint">
              {expired ? (
                <span className="text-error" role="alert">
                  Code has expired. Request a new one below.
                </span>
              ) : (
                <>
                  Code expires in{" "}
                  <strong className="text-gold-muted">
                    {formatTime(timeLeft)}
                  </strong>
                </>
              )}
            </p>
            {verifyError && (
              <p id="code-error" className="input-hint error" role="alert">
                {verifyError}
              </p>
            )}
          </div>

          <button
            className="btn-primary mt-md"
            onClick={() => submitCode(code)}
            disabled={!canVerify}
            aria-disabled={!canVerify}
          >
            {isVerifying ? "Verifying…" : "Verify Email"}
          </button>

          <p className="auth-footer mt-4">
            Didn&apos;t receive it?{" "}
            <button
              type="button"
              className={
                canResend ? "modal-trigger-link" : "text-text-muted text-sm"
              }
              onClick={handleResend}
              aria-disabled={!canResend}
            >
              {isResending
                ? "Sending…"
                : cooldownLeft > 0
                  ? `Resend again in ${formatTime(cooldownLeft)}`
                  : "Resend code"}
            </button>
          </p>
          <p className="sr-only" role="status">
            {resendNotice}
          </p>
          <p className="auth-footer">
            <Link href="/auth/signup">Change email</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
