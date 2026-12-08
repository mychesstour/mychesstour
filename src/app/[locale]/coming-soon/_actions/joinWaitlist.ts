"use server";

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
  if (!isPreLaunch())
    return { error: "The waitlist is closed.", submitted: false };

  const email = formData.get("email")?.toString().trim();
  const userType = formData.get("user_type")?.toString();

  if (!email)
    return { error: "Please enter your email address.", submitted: false };

  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email))
    return { error: "Please enter a valid email address.", submitted: false };

  if (!isWaitlistRole(userType))
    return { error: "Please choose your role.", submitted: false };

  const { error } = await supabaseAdmin
    .from("waitlist")
    .insert({ email, user_type: userType });

  if (error && error.code !== UNIQUE_VIOLATION) {
    logInternalError("Waitlist: could not add an email", error);
    return {
      error:
        "Something went wrong. Please contact us at support@mychesstour.com for support.",
      submitted: false,
    };
  }

  return { error: null, submitted: true };
}
