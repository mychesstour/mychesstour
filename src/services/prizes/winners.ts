import { supabaseAdmin } from "@/services/supabase/admin";
import { parseSentinel } from "@/services/payouts/format";

export interface TournamentWinnerView {
  id: string;
  category: string;
  place: string | null;
  user_id: string;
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
      "id, category, place, user_id, entered_at, winner:users!user_id(first_name, last_name)",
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
      user_id: row.user_id,
      winner_name: winnerDisplayName(row.winner),
      entered_at: row.entered_at,
    })),
  };
}

const NOT_ALLOWED: Record<string, string> = {
  tournament_not_published: "The tournament isn't published.",
  tournament_cancelled: "The tournament has been cancelled.",
  cancellation_pending:
    "A cancellation request for this tournament is under review.",
  tournament_not_finished: "Winners can be entered from the last day of play.",
  results_final:
    "The results are final. Contact support if one of them is wrong.",
  prize_not_declared: "That prize isn't one this tournament declares.",
  prize_paid_by_platform:
    "MY Chess Tour pays this prize, so enter its winner with the amount instead.",
  winner_not_registered:
    "The winner must be a confirmed participant of this tournament.",
};

export function describeWinnerRefusal(
  message: string | null | undefined,
): string | null {
  const parsed = parseSentinel(message);
  if (!parsed || parsed.sentinel !== "TOURNAMENT_WINNER_NOT_ALLOWED") {
    return null;
  }
  return (
    NOT_ALLOWED[parsed.detail.trim()] ?? "This winner can't be entered now."
  );
}
