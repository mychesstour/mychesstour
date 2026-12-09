import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import {
  getVerificationCode,
  deleteVerificationCode,
} from "@/services/redis/redis";
import {
  getVerifyAttempts,
  recordVerifyAttempt,
  resetVerifyAttempts,
  MAX_VERIFY_ATTEMPTS,
} from "@/services/rate-limit/auth";
import { SIGNUP_STEP_COOKIE } from "@/lib/auth/signup-cookie";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

async function handlePost(request: NextRequest) {
  let body: unknown;

  try {
    body = await request.json();
  } catch (err) {
    console.error("Failed to parse JSON body in verify-code endpoint", err);
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const { email, code } = body as {
    email?: string;
    code?: string;
  };

  if (!email || typeof email !== "string") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("emailRequired"),
        },
      },
      { status: 400 },
    );
  }

  if (!code || typeof code !== "string") {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("codeRequired") },
      },
      { status: 400 },
    );
  }

  const normalized = email.toLowerCase().trim();

  // Brute-force guard: once too many wrong codes have been tried, stop checking
  // until the code window expires (the user must request a fresh code).
  const attempts = await getVerifyAttempts(normalized);
  if (attempts >= MAX_VERIFY_ATTEMPTS) {
    return NextResponse.json(
      {
        error: {
          code: "TOO_MANY_ATTEMPTS",
          message: errorText("codeTooManyAttempts"),
        },
      },
      { status: 429 },
    );
  }

  const stored = await getVerificationCode(normalized);
  if (!stored) {
    return NextResponse.json(
      {
        error: {
          code: "CODE_EXPIRED",
          message: errorText("codeExpired"),
        },
      },
      { status: 410 },
    );
  }

  if (stored.toUpperCase() !== code.toUpperCase()) {
    const count = await recordVerifyAttempt(normalized);
    if (count >= MAX_VERIFY_ATTEMPTS) {
      return NextResponse.json(
        {
          error: {
            code: "TOO_MANY_ATTEMPTS",
            message: errorText("codeTooManyAttempts"),
          },
        },
        { status: 429 },
      );
    }
    const remaining = MAX_VERIFY_ATTEMPTS - count;
    return NextResponse.json(
      {
        error: {
          code: "CODE_INVALID",
          message: errorText("codeIncorrect", { remaining }),
        },
      },
      { status: 422 },
    );
  }

  // Code is correct — clear the failed-attempt counter.
  await resetVerifyAttempts(normalized);

  // Mark the user as verified in public.users
  const { error: updateError } = await supabaseAdmin
    .from("users")
    .update({ is_verified: true, verified_at: new Date().toISOString() })
    .eq("email", normalized);

  if (updateError) {
    console.error(
      "Failed to update verification status for:",
      normalized,
      updateError,
    );
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("verifyFailed"),
        },
      },
      { status: 500 },
    );
  }

  // Mint a session for the already-existing, now-verified user without the
  // password ever leaving the server. admin.generateLink only generates the
  // token (it does not send an email), and verifyOtp on the SSR client writes
  // the session cookies onto the response.
  const { data: link, error: linkError } =
    await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: normalized,
    });

  if (linkError || !link.properties?.hashed_token) {
    console.error(
      "Failed to generate session link for:",
      normalized,
      linkError,
    );
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("verifiedSignInFailed"),
        },
      },
      { status: 500 },
    );
  }

  const supabase = await createClient();
  const { error: signInError } = await supabase.auth.verifyOtp({
    type: "magiclink",
    token_hash: link.properties.hashed_token,
  });

  if (signInError) {
    console.error(
      "Failed to sign in after verification:",
      normalized,
      signInError,
    );
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("verifiedSignInFailed"),
        },
      },
      { status: 500 },
    );
  }

  // Consume the code so it can't be replayed now that verification succeeded.
  // Best-effort: the user is already verified and signed in, so a Redis hiccup
  // here shouldn't fail the request (the code expires on its own TTL anyway).
  try {
    await deleteVerificationCode(normalized);
  } catch (err) {
    console.error(
      "Failed to delete verification code after success for:",
      normalized,
      err,
    );
  }

  // Email is verified and the user is signed in — onboarding is complete.
  // Clear the now-stale signup step cookie; the client redirects into the app.
  const response = NextResponse.json(
    { message: errorText("emailVerified") },
    { status: 200 },
  );
  response.cookies.delete(SIGNUP_STEP_COOKIE);
  return response;
}

export const POST = withRequestLocale(
  withAuditContext("auth.signup.verify-code", handlePost),
);
