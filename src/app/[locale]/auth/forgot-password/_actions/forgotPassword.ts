"use server";

import { getTranslations } from "next-intl/server";
import { validateForgotPasswordForm } from "@/services/auth/auth-validation";
import { supabaseAdmin } from "@/services/supabase/admin";
import { sendPasswordResetEmail } from "@/services/email/email";
import { ForgotPasswordState } from "../types";
import { currentLocale, localePath } from "@/i18n/server";

export async function forgotPassword(
  _prevState: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  const email = formData.get("email")?.toString().trim() ?? "";

  const { errors, isValid } = validateForgotPasswordForm(email);

  if (!isValid) {
    const t = await getTranslations("Validation");
    return { error: t(errors.email ?? "emailInvalid"), submitted: false };
  }

  // Generate only the recovery token (no email is sent by Supabase). We build
  // our own callback link from `hashed_token` and verify it server-side with
  // `verifyOtp`, which — unlike the PKCE `code` flow — does not depend on a
  // `code_verifier` cookie that an admin-generated link never sets.
  const { data, error } = await supabaseAdmin.auth.admin.generateLink({
    type: "recovery",
    email,
  });

  // Always succeed to prevent email enumeration attacks. A failure to send
  // (e.g. an email outage) must not surface a different response than success,
  // so swallow the error here and log it for observability.
  if (!error && data.properties?.hashed_token) {
    const params = new URLSearchParams({
      token_hash: data.properties.hashed_token,
      type: "recovery",
      next: await localePath("/auth/update-password"),
    });
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
    const resetLink = `${siteUrl}/api/v1/auth/callback?${params.toString()}`;
    try {
      await sendPasswordResetEmail(email, resetLink, await currentLocale());
    } catch (sendError) {
      console.error("Failed to send password reset email:", sendError);
    }
  }

  return { error: null, submitted: true };
}
