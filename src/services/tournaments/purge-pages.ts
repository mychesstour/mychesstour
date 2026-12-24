import { revalidateTag } from "next/cache";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { supabaseAdmin } from "@/services/supabase/admin";

export async function purgeTournamentPages(tournamentId: string) {
  const { data: tournament } = await supabaseAdmin
    .from("tournaments")
    .select("slug")
    .eq("id", tournamentId)
    .maybeSingle();

  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  if (tournament?.slug) {
    revalidateTag(tournamentTag(tournament.slug), PURGE_PROFILE);
  }
}
