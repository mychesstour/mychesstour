"use server";

import { getTranslations } from "next-intl/server";
import { afterResponse } from "@/lib/http/after-response";
import { logInternalError } from "@/lib/http/internal-error";
import { notifyPasswordChanged } from "@/services/accounts/notify";
import { validateUpdatePasswordForm } from "@/services/auth/auth-validation";
import { checkCurrentPassword } from "@/services/auth/current-password";
import {
  clearLoginAttempts,
  getLoginLock,
  LOGIN_LOCK_SECONDS,
  recordLoginFailure,
} from "@/services/rate-limit/auth";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";

export type ChangePasswordField =
  | "currentPassword"
  | "password"
  | "confirmPassword";

export interface ChangePasswordResult {
  changed: boolean;
  error: string | null;
  fieldErrors: Partial<Record<ChangePasswordField, string>>;
}

const refuse = (
  error: string | null,
  fieldErrors: ChangePasswordResult["fieldErrors"] = {},
): ChangePasswordResult => ({ changed: false, error, fieldErrors });

export async function changePassword(
  formData: FormData,
): Promise<ChangePasswordResult> {
  const read = (field: ChangePasswordField) =>
    formData.get(field)?.toString() ?? "";
  const currentPassword = read("currentPassword");
  const password = read("password");

  const t = await getTranslations();
  const claims = await getAuthClaims();
  if (!claims?.email) return refuse(t("PasswordSettings.signInAgain"));
  const { id, email } = claims;

  const { errors } = validateUpdatePasswordForm(
    password,
    read("confirmPassword"),
  );
  const fieldErrors: ChangePasswordResult["fieldErrors"] = {};
  if (!currentPassword) {
    fieldErrors.currentPassword = t("PasswordSettings.currentRequired");
  }
  if (errors.password) {
    fieldErrors.password = t(`Validation.${errors.password}`);
  } else if (password === currentPassword) {
    fieldErrors.password = t("Auth.updatePassword.samePassword");
  }
  if (errors.confirmPassword) {
    fieldErrors.confirmPassword = t(`Validation.${errors.confirmPassword}`);
  }
  if (Object.keys(fieldErrors).length > 0) return refuse(null, fieldErrors);

  const locked = (seconds: number) =>
    refuse(t("PasswordSettings.locked", { minutes: Math.ceil(seconds / 60) }));
  const lockedSeconds = await getLoginLock(email);
  if (lockedSeconds > 0) return locked(lockedSeconds);

  const check = await checkCurrentPassword(email, currentPassword);
  if (check === "failed") return refuse(t("Common.internalError"));
  if (check === "wrong") {
    const remaining = await recordLoginFailure(email);
    if (remaining === 0) return locked(LOGIN_LOCK_SECONDS);
    return refuse(null, {
      currentPassword: t("PasswordSettings.currentWrong", { count: remaining }),
    });
  }
  await clearLoginAttempts(email);

  const { auth } = await createClient();
  const { error } = await auth.updateUser({
    password,
    current_password: currentPassword,
  });
  if (error) {
    switch (error.code) {
      case "same_password":
        return refuse(null, {
          password: t("Auth.updatePassword.samePassword"),
        });
      case "weak_password":
        return refuse(null, { password: error.message });
      case "session_not_found":
      case "session_expired":
      case "reauthentication_needed":
        return refuse(t("PasswordSettings.signInAgain"));
    }
    if (error.name === "AuthSessionMissingError") {
      return refuse(t("PasswordSettings.signInAgain"));
    }
    logInternalError("Change password: updateUser failed", error);
    return refuse(t("Common.internalError"));
  }

  const { error: signOutError } = await auth.signOut({ scope: "others" });
  if (signOutError) {
    logInternalError(
      `Change password: signing user ${id} out elsewhere failed`,
      signOutError,
    );
  }

  afterResponse(() => notifyPasswordChanged(id));
  return { changed: true, error: null, fieldErrors: {} };
}
