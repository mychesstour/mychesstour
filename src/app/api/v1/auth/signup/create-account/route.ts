import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { storeVerificationCode } from "@/services/redis/redis";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { sendVerificationEmail } from "@/services/email/email";
import {
  NAME_PATTERN,
  checkPasswordRequirements,
  invalidDateOfBirthError,
  validateEmail,
} from "@/services/auth/auth-validation";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { requestLocale } from "@/i18n/request-locale";
import { translatorFor } from "@/i18n/translator";
import {
  SIGNUP_STEP_COOKIE,
  SIGNUP_STEP_MAX_AGE,
} from "@/lib/auth/signup-cookie";
import { TERMS_VERSION } from "@/lib/reference/legal";
import { generateCode } from "@/services/auth/verification-code";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

// Undo a freshly-created account when a post-creation step (storing/sending the
// verification code) fails — otherwise the half-provisioned account would block
// the user from ever retrying signup (the email already exists).
// public.users has no FK to auth.users, so both must be removed explicitly; the
// player_profiles row cascades from public.users via ON DELETE CASCADE.
//
// Takes the AUTH id (what auth.admin.createUser returns). The users row is
// matched on auth_user_id, not id — those are equal for self-signup today, but
// relying on that here would make the rollback silently no-op the moment they
// diverge, leaving exactly the half-provisioned account this exists to prevent.
async function rollbackAccount(authUserId: string): Promise<void> {
  const { error: dbDeleteError } = await supabaseAdmin
    .from("users")
    .delete()
    .eq("auth_user_id", authUserId);
  if (dbDeleteError) {
    console.error(
      "Failed to roll back users row for auth ID:",
      authUserId,
      dbDeleteError,
    );
  }

  const { error: authDeleteError } =
    await supabaseAdmin.auth.admin.deleteUser(authUserId);
  if (authDeleteError) {
    console.error(
      "Failed to roll back auth user for ID:",
      authUserId,
      authDeleteError,
    );
  }
}

async function handlePost(request: NextRequest) {
  const t = translatorFor(requestLocale(request));
  // Per-IP rate limit so the email-existence response can't be used to probe
  // which addresses are registered at scale.
  const limited = await enforceRateLimit("signup", request, null);
  if (limited) return limited;

  let body: unknown;

  try {
    body = await request.json();
  } catch (err) {
    console.error("Failed to parse JSON body in create-account endpoint", err);
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const { email, password, firstName, lastName, termsAccepted, dateOfBirth } =
    body as {
      email?: string;
      password?: string;
      firstName?: string;
      lastName?: string;
      termsAccepted?: boolean;
      dateOfBirth?: string;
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

  if (!password || typeof password !== "string") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("passwordRequired"),
        },
      },
      { status: 400 },
    );
  }

  if (!firstName || typeof firstName !== "string") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("firstNameRequired"),
        },
      },
      { status: 400 },
    );
  }

  if (!lastName || typeof lastName !== "string") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("lastNameRequired"),
        },
      },
      { status: 400 },
    );
  }

  // Consent is a condition of creating the account, so it is enforced here and
  // not only by the checkbox in auth-validation.ts — a direct API call must not
  // be able to create an account with no acceptance on file.
  if (termsAccepted !== true) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: t("Validation.termsRequired"),
        },
      },
      { status: 400 },
    );
  }

  const dob = typeof dateOfBirth === "string" ? dateOfBirth : "";
  const dobError = invalidDateOfBirthError(dob);
  if (dobError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: t(`Validation.${dobError}`),
        },
      },
      { status: 400 },
    );
  }

  if (isUnderAdultAge(dob)) {
    return NextResponse.json(
      {
        error: {
          code: "UNDER_18",
          message: t("Validation.under18SelfAccount"),
        },
      },
      { status: 422 },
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

  if (!NAME_PATTERN.test(firstName.trim())) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: t("Validation.firstNameCharacters"),
        },
      },
      { status: 400 },
    );
  }
  if (!NAME_PATTERN.test(lastName.trim())) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: t("Validation.lastNameCharacters"),
        },
      },
      { status: 400 },
    );
  }

  // Enforce the same complexity rules the client applies, so a direct API call
  // can't create an account with a weak password.
  const passwordReqs = checkPasswordRequirements(password);
  if (!Object.values(passwordReqs).every(Boolean)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("passwordRules"),
        },
      },
      { status: 400 },
    );
  }

  const { data: registered, error: dbError } = await supabaseAdmin.rpc(
    "email_registered",
    { p_email: normalized },
  );

  if (dbError) {
    console.error(
      "Database error while checking existing email: %s",
      normalized,
      dbError,
    );
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: errorText("emailCheckFailed"),
        },
      },
      { status: 500 },
    );
  }

  if (registered === true) {
    return NextResponse.json(
      {
        error: {
          code: "EMAIL_EXISTS",
          message: errorText("emailTaken"),
        },
      },
      { status: 409 },
    );
  }

  // Supabase Auth securely stores the password itself (auth.users.encrypted_password)
  // and login uses signInWithPassword — so we don't store our own hash anywhere.
  const { data: created, error: authError } =
    await supabaseAdmin.auth.admin.createUser({
      email: normalized,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: firstName,
        last_name: lastName,
        // handle_new_user copies this onto users.terms_version and stamps
        // terms_accepted_at, so the record of WHICH terms were accepted is
        // written in the same statement that creates the row. The value is the
        // server's constant — a client-supplied version would be evidence of
        // nothing.
        terms_version: TERMS_VERSION,
        date_of_birth: dob,
        locale: apiLocale(),
      },
    });

  if (authError) {
    if (
      authError.code === "email_exists" ||
      authError.message?.toLowerCase().includes("already registered")
    ) {
      return NextResponse.json(
        {
          error: {
            code: "EMAIL_EXISTS",
            message: errorText("emailTaken"),
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse("Failed to create auth user", authError);
  }

  const userId = created.user?.id;
  const code = generateCode();

  try {
    await storeVerificationCode(normalized, code);
  } catch (err) {
    console.error(
      `Failed to store verification code for: ${normalized} with error: ${err}`,
    );
    if (userId) await rollbackAccount(userId);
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
    if (userId) await rollbackAccount(userId);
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

  const response = NextResponse.json(
    { message: errorText("accountCreated") },
    { status: 201 },
  );
  response.cookies.set(SIGNUP_STEP_COOKIE, "verify", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SIGNUP_STEP_MAX_AGE,
  });
  return response;
}

export const POST = withRequestLocale(
  withAuditContext("auth.signup.create-account", handlePost),
);
