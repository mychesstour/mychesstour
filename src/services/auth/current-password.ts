import { isAuthApiError } from "@supabase/supabase-js";
import { logInternalError } from "@/lib/http/internal-error";
import { createAnonClient } from "@/services/supabase/anon";

export type PasswordCheck = "correct" | "wrong" | "failed";

export async function checkCurrentPassword(
  email: string,
  password: string,
): Promise<PasswordCheck> {
  const { auth } = createAnonClient();
  const { error } = await auth.signInWithPassword({ email, password });
  if (!error) {
    await auth.signOut({ scope: "local" });
    return "correct";
  }
  if (isAuthApiError(error) && error.code === "invalid_credentials") {
    return "wrong";
  }
  logInternalError("Change password: the current password check failed", error);
  return "failed";
}
