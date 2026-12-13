"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getTranslations } from "next-intl/server";
import { isPreLaunch } from "@/lib/pre-launch";
import { isWaitlistRole, type WaitlistRole } from "@/lib/waitlist-roles";
import { logInternalError } from "@/lib/http/internal-error";
import { supabaseAdmin } from "@/services/supabase/admin";

export interface WaitlistState {
  error: string | null;
  submitted: boolean;
}

interface WaitlistDatabase {
  public: {
    Tables: {
      waitlist: {
        Row: { email: string; user_type: WaitlistRole; created_at: string };
        Insert: {
          email: string;
          user_type: WaitlistRole;
          created_at?: string;
        };
        Update: {
          email?: string;
          user_type?: WaitlistRole;
          created_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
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

  const waitlistClient =
    supabaseAdmin as unknown as SupabaseClient<WaitlistDatabase>;
  const { error } = await waitlistClient
    .from("waitlist")
    .insert({ email, user_type: userType });

  if (error && error.code !== UNIQUE_VIOLATION) {
    logInternalError("Waitlist: could not add an email", error);
    return { error: t("failed"), submitted: false };
  }

  return { error: null, submitted: true };
}
