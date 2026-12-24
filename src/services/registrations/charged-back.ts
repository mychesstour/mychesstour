import { supabaseAdmin } from "@/services/supabase/admin";

export async function loadChargedBackIds(tournamentId: string) {
  const { data, error } = await supabaseAdmin.rpc(
    "charged_back_registrations",
    { p_tournament_id: tournamentId },
  );
  return {
    ids: new Set((data ?? []).map((row) => row.registration_id)),
    error,
  };
}
