import { TERMS_VERSION } from "@/lib/reference/legal";
import { supabaseAdmin } from "@/services/supabase/admin";

export async function recordOwnTermsAcceptance(
  userId: string,
): Promise<{ message: string } | null> {
  const { data: player, error } = await supabaseAdmin
    .from("players")
    .select("id")
    .eq("user_id", userId)
    .single();
  if (error) return error;
  const { error: insertError } = await supabaseAdmin
    .from("terms_acceptances")
    .insert({
      version: TERMS_VERSION,
      accepted_by: userId,
      on_behalf: player.id,
    });
  return insertError;
}
