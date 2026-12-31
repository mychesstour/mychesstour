"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, isLocale } from "@/i18n/locales";
import { localizePath, splitLocale } from "@/i18n/paths";
import { currentLocale } from "@/i18n/server";
import { afterResponse } from "@/lib/http/after-response";
import { sendAccountDeletionEmails } from "@/services/accounts/notify";
import { cookies } from "next/headers";
import { validateLoginForm } from "@/services/auth/auth-validation";
import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  clearLoginAttempts,
  getLoginLock,
  LOGIN_LOCK_SECONDS,
  recordLoginFailure,
} from "@/services/rate-limit/auth";
import { sendSignupVerificationCode } from "@/services/auth/verification-code";
import {
  SIGNUP_STEP_COOKIE,
  SIGNUP_STEP_MAX_AGE,
} from "@/lib/auth/signup-cookie";
import { SESSION_ONLY_COOKIE } from "@/lib/auth/session-cookie";
import type { LoginState } from "../types";

export async function login(
  _prevState: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const email = formData.get("email")?.toString().trim() ?? "";
  const password = formData.get("password")?.toString() ?? "";
  const keepSignedIn = formData.get("keepSignedIn") === "on";
  const rawRedirectTo = formData.get("redirectTo")?.toString() ?? "";
  const safeRedirectTo =
    rawRedirectTo.startsWith("/") && !rawRedirectTo.startsWith("//")
      ? rawRedirectTo
      : "/";

  const { errors, isValid } = validateLoginForm({
    email,
    password,
    keepSignedIn,
  });

  const t = await getTranslations();

  if (!isValid) {
    const firstError = errors.email ?? errors.password;
    return {
      error: firstError
        ? t(`Validation.${firstError}`)
        : t("Auth.login.fillRequired"),
      attemptsRemaining: null,
      locked: false,
      lockedSeconds: null,
    };
  }

  const lockedSeconds = await getLoginLock(email);
  if (lockedSeconds > 0) {
    return {
      error: null,
      attemptsRemaining: 0,
      locked: true,
      lockedSeconds,
    };
  }

  // When the user does not keep signed in, write the auth cookies as
  // session-only so they clear when the browser closes.
  const supabase = await createClient({ sessionOnly: !keepSignedIn });
  const { data: signedIn, error: authError } =
    await supabase.auth.signInWithPassword({
      email,
      password,
    });

  if (authError) {
    const remaining = await recordLoginFailure(email);
    if (remaining === 0) {
      return {
        error: null,
        attemptsRemaining: 0,
        locked: true,
        lockedSeconds: LOGIN_LOCK_SECONDS,
      };
    }

    return {
      error: t("Auth.login.incorrect"),
      attemptsRemaining: remaining,
      locked: false,
      lockedSeconds: null,
    };
  }

  afterResponse(() => sendAccountDeletionEmails(signedIn.user.id));

  // Check that the account has been verified
  const { data: userRecord } = await supabaseAdmin
    .from("users")
    .select("verified_at, locale")
    .eq("email", email.toLowerCase().trim())
    .maybeSingle();

  if (!userRecord?.verified_at) {
    // Correct password — drop any failed-attempt tracking before routing on.
    await clearLoginAttempts(email);

    // Don't dead-end on an error message. Sign them out (this device only),
    // send a fresh code, and signal the client to carry them into the
    // verification step.
    await supabase.auth.signOut({ scope: "local" });

    try {
      await sendSignupVerificationCode(
        email.toLowerCase().trim(),
        isLocale(userRecord?.locale)
          ? userRecord.locale
          : await currentLocale(),
      );
    } catch (err) {
      console.error("Failed to send verification code during login:", err);
    }

    // Allow the verify route (the proxy gates it on this step cookie).
    const cookieStore = await cookies();
    cookieStore.set(SIGNUP_STEP_COOKIE, "verify", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SIGNUP_STEP_MAX_AGE,
    });

    return {
      error: null,
      attemptsRemaining: null,
      locked: false,
      lockedSeconds: null,
      needsVerification: true,
    };
  }

  // Success — clear any failed-attempt tracking
  await clearLoginAttempts(email);

  // Record the persistence choice so later token refreshes stay session-only.
  // The browser refreshes too and must read it, so it can't be httpOnly.
  const cookieStore = await cookies();
  if (keepSignedIn) {
    cookieStore.delete(SESSION_ONLY_COOKIE);
  } else {
    cookieStore.set(SESSION_ONLY_COOKIE, "1", {
      sameSite: "lax",
      path: "/",
    });
  }

  const savedLocale = isLocale(userRecord.locale)
    ? userRecord.locale
    : await currentLocale();
  cookieStore.set(LOCALE_COOKIE, savedLocale, {
    sameSite: "lax",
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
  });

  redirect(localizePath(splitLocale(safeRedirectTo).path, savedLocale));
}
