import { supabaseAdmin } from "@/services/supabase/admin";

export async function loadChargedBackIds(tournamentIds: string[]) {
  const { data, error } = await supabaseAdmin.rpc(
    "charged_back_registrations",
    { p_tournament_ids: tournamentIds },
  );
  const rows = data ?? [];
  return {
    ids: new Set(rows.map((row) => row.registration_id)),
    lostIds: new Set(
      rows.filter((row) => row.dispute_lost).map((row) => row.registration_id),
    ),
    error,
  };
}
