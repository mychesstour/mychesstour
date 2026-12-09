import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { storeVerificationCode } from "@/services/redis/redis";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import {
  startResendCooldown,
  clearResendCooldown,
} from "@/services/rate-limit/auth";
import { sendVerificationEmail } from "@/services/email/email";
import { validateEmail } from "@/services/auth/auth-validation";
import { generateCode } from "@/services/auth/verification-code";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

// A single response shared by every account-state outcome (missing account,
// already verified, code sent, or silently throttled) so this endpoint can't
// be used to discover whether an email is registered or its verification state.
function genericOk() {
  return NextResponse.json(
    {
      message: errorText("codeResent"),
    },
    { status: 200 },
  );
}

async function handlePost(request: NextRequest) {
  // Per-IP rate limit (consistent with the other signup endpoints) to cap
  // cross-email probing.
  const limited = await enforceRateLimit("signup", request, null);
  if (limited) return limited;

  let body: unknown;

  try {
    body = await request.json();
  } catch (err) {
    console.error("Failed to parse JSON body in request-code endpoint", err);
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const { email } = body as { email?: string };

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

  const normalized = email.toLowerCase().trim();

  if (!validateEmail(normalized)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidEmailFormat"),
        },
      },
      { status: 400 },
    );
  }

  const { data: user, error: dbError } = await supabaseAdmin
    .from("users")
    .select("id, is_verified")
    .eq("email", normalized)
    .maybeSingle();

  if (dbError) {
    console.error(
      "Database error while looking up user for resend: %s",
      normalized,
      dbError,
    );
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("accountLookupFailed"),
        },
      },
      { status: 500 },
    );
  }

  // Only actually send for an existing, unverified account. Missing and
  // already-verified accounts fall through to the same generic response so
  // neither case is distinguishable from a successful resend.
  if (!user || user.is_verified) {
    return genericOk();
  }

  // Throttle real sends (anti email-bombing), but never surface the cooldown —
  // a 429 here would reveal the address is registered and unverified.
  const cooldown = await startResendCooldown(normalized);
  if (cooldown > 0) {
    return genericOk();
  }

  const code = generateCode();

  try {
    await storeVerificationCode(normalized, code);
  } catch (err) {
    console.error(
      `Failed to store verification code for: ${normalized} with error: ${err}`,
    );
    // Release the cooldown so the user isn't locked out over a failed send.
    await clearResendCooldown(normalized);
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("codeStoreFailed"),
        },
      },
      { status: 500 },
    );
  }

  try {
    await sendVerificationEmail(normalized, code, apiLocale());
  } catch (err) {
    console.error(
      `Failed to send verification email for: ${normalized} with error: ${err}`,
    );
    await clearResendCooldown(normalized);
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("codeSendFailed"),
        },
      },
      { status: 500 },
    );
  }

  return genericOk();
}

export const POST = withRequestLocale(handlePost);
