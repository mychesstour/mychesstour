"use server";

import { getTranslations } from "next-intl/server";
import { isPreLaunch } from "@/lib/pre-launch";
import { isWaitlistRole } from "@/lib/waitlist-roles";
import { logInternalError } from "@/lib/http/internal-error";
import { supabaseAdmin } from "@/services/supabase/admin";

export interface WaitlistState {
  error: string | null;
  submitted: boolean;
}

const EMAIL_MAX_LENGTH = 255;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNIQUE_VIOLATION = "23505";

export async function joinWaitlist(
  _prevState: WaitlistState,
  formData: FormData,
): Promise<WaitlistState> {
  const t = await getTranslations("ComingSoon");
  if (!isPreLaunch()) return { error: t("closed"), submitted: false };

  const email = formData.get("email")?.toString().trim();
  const userType = formData.get("user_type")?.toString();

  if (!email) return { error: t("emailRequired"), submitted: false };

  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email))
    return { error: t("emailInvalid"), submitted: false };

  if (!isWaitlistRole(userType))
    return { error: t("roleRequired"), submitted: false };

  const { error } = await supabaseAdmin
    .from("waitlist")
    .insert({ email, user_type: userType });

  if (error && error.code !== UNIQUE_VIOLATION) {
    logInternalError("Waitlist: could not add an email", error);
    return { error: t("failed"), submitted: false };
  }

  return { error: null, submitted: true };
}
