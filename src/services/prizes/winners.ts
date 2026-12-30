import { errorText, type ErrorKey } from "@/i18n/api-locale";
import { supabaseAdmin } from "@/services/supabase/admin";
import { parseSentinel } from "@/services/payouts/format";

export interface TournamentWinnerView {
  prize_id: string;
  player_id: string | null;
  winner_name: string | null;
  winner_entered_at: string;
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
    .from("tournament_prizes")
    .select(
      "id, winner, winner_entered_at, player:players!winner(first_name, last_name)",
    )
    .eq("tournament_id", tournamentId)
    .not("winner_entered_at", "is", null)
    .order("winner_entered_at", { ascending: true });
  if (error) return { ok: false, error };
  return {
    ok: true,
    winners: (data ?? []).flatMap((row) =>
      row.winner_entered_at
        ? [
            {
              prize_id: row.id,
              player_id: row.winner,
              winner_name: row.winner ? winnerDisplayName(row.player) : null,
              winner_entered_at: row.winner_entered_at,
            },
          ]
        : [],
    ),
  };
}

const NOT_ALLOWED: Record<string, ErrorKey> = {
  tournament_not_published: "winnerTournamentNotPublished",
  tournament_cancelled: "winnerTournamentCancelled",
  cancellation_pending: "winnerCancellationPending",
  tournament_not_finished: "winnerNotFinished",
  results_final: "winnerResultsFinal",
  winner_not_registered: "winnerNotParticipant",
  winner_charged_back: "winnerChargedBack",
  winner_not_oku: "winnerNotOku",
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
