import { supabaseAdmin } from "@/services/supabase/admin";

export async function lookupAppUserId(
  authUserId: string,
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("users")
    .select("id")
    .eq("id", authUserId)
    .maybeSingle();

  if (error) {
    console.error(
      "Failed to resolve app user id for auth user",
      authUserId,
      error,
    );
    return null;
  }

  return (data?.id as string | undefined) ?? null;
}

export async function lookupAppPlayerId(
  appUserId: string,
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("player_profiles")
    .select("id")
    .eq("user_id", appUserId)
    .maybeSingle();

  if (error) {
    console.error(
      "Failed to resolve the player row for user",
      appUserId,
      error,
    );
    return null;
  }

  return data?.id ?? null;
}
