import { createClient } from "@/services/supabase/server";

export async function profileClaimRequestedAt(
  userId: string,
): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("users")
    .select("profile_claim_requested_at")
    .eq("id", userId)
    .maybeSingle();
  if (error) {
    console.error("Failed to read when a profile claim was sent", error);
  }
  return data?.profile_claim_requested_at ?? null;
}
