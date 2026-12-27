import { createAnonClient } from "@/services/supabase/anon";

export async function loadParticipantCounts(tournamentIds: string[]) {
  const counts: Record<string, number> = {};
  if (tournamentIds.length === 0) return { counts, error: null };

  const { data, error } = await createAnonClient().rpc(
    "get_participant_counts",
    {
      tournament_ids: tournamentIds,
    },
  );
  for (const row of data ?? []) counts[row.tournament_id] = row.count;
  return { counts, error };
}
