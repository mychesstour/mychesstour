import { errorText, type ErrorKey } from "@/i18n/api-locale";
import { supabaseAdmin } from "@/services/supabase/admin";
import { parseSentinel } from "@/services/payouts/format";

export interface TournamentWinnerView {
  id: string;
  category: string;
  place: string | null;
  player_id: string;
  winner_name: string;
  entered_at: string;
}

export type WinnersResult =
  | { ok: true; winners: TournamentWinnerView[] }
  | { ok: false; error: { code?: string; message: string } };

export function winnerDisplayName(
  user: { first_name: string | null; last_name: string | null } | null,
): string {
  return (
    [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "Player"
  );
}

export async function listTournamentWinners(
  tournamentId: string,
): Promise<WinnersResult> {
  const { data, error } = await supabaseAdmin
    .from("tournament_winners")
    .select(
      "id, category, place, player_id, entered_at, winner:player_profiles!player_id(first_name, last_name)",
    )
    .eq("tournament_id", tournamentId)
    .order("entered_at", { ascending: true });
  if (error) return { ok: false, error };
  return {
    ok: true,
    winners: (data ?? []).map((row) => ({
      id: row.id,
      category: row.category,
      place: row.place,
      player_id: row.player_id,
      winner_name: winnerDisplayName(row.winner),
      entered_at: row.entered_at,
    })),
  };
}

const NOT_ALLOWED: Record<string, ErrorKey> = {
  tournament_not_published: "winnerTournamentNotPublished",
  tournament_cancelled: "winnerTournamentCancelled",
  cancellation_pending: "winnerCancellationPending",
  tournament_not_finished: "winnerNotFinished",
  results_final: "winnerResultsFinal",
  prize_not_declared: "winnerPrizeNotDeclared",
  prize_paid_by_platform: "winnerPlatformPrize",
  winner_not_registered: "winnerNotParticipant",
};

export function describeWinnerRefusal(
  message: string | null | undefined,
): string | null {
  const parsed = parseSentinel(message);
  if (!parsed || parsed.sentinel !== "TOURNAMENT_WINNER_NOT_ALLOWED") {
    return null;
  }
  return errorText(NOT_ALLOWED[parsed.detail.trim()] ?? "winnerNotAllowed");
}
