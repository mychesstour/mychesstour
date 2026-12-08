"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/server";
import { validateUpdatePasswordForm } from "@/services/auth/auth-validation";
import { createClient } from "@/services/supabase/server";
import { logInternalError } from "@/lib/http/internal-error";
import type { UpdatePasswordState } from "../types";

export async function updatePassword(
  _prevState: UpdatePasswordState,
  formData: FormData,
): Promise<UpdatePasswordState> {
  const password = formData.get("password")?.toString() ?? "";
  const confirmPassword = formData.get("confirmPassword")?.toString() ?? "";

  const { errors, isValid } = validateUpdatePasswordForm(
    password,
    confirmPassword,
  );

  const t = await getTranslations();

  if (!isValid) {
    return {
      error: null,
      fieldErrors: {
        password: errors.password && t(`Validation.${errors.password}`),
        confirmPassword:
          errors.confirmPassword &&
          t(`Validation.${errors.confirmPassword}`),
      },
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });

  if (error) {
    const problem = describeUpdateError(error);
    return {
      error:
        problem === "weak"
          ? error.message
          : problem === "internalError"
            ? t("Common.internalError")
            : t(`Auth.updatePassword.${problem}`),
      fieldErrors: {},
    };
  }

  // The recovery link created an authenticated session. Clear it so the user
  // re-authenticates with their new password instead of landing on the login
  // page while silently still signed in.
  await supabase.auth.signOut();

  redirect(await localePath("/auth/login?message=password-updated"));
}

// The auth server's messages are not all written for end users (an unexpected
// failure can surface a database error), so only the cases a user can act on
// get their own text; everything else is logged and replaced.
function describeUpdateError(error: {
  code?: string;
  name?: string;
  message: string;
}): "samePassword" | "weak" | "linkExpired" | "internalError" {
  if (error.code === "same_password") return "samePassword";
  if (error.code === "weak_password") {
    // The auth server's own wording of the password policy that was not met.
    return "weak";
  }
  if (
    error.name === "AuthSessionMissingError" ||
    error.code === "session_not_found" ||
    error.code === "session_expired"
  ) {
    return "linkExpired";
  }
  logInternalError("Update password: updateUser failed", error);
  return "internalError";
}
