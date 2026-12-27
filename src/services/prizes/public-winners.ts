import { supabaseAdmin } from "@/services/supabase/admin";
import { hasDeletedAccount } from "@/lib/profile/deleted-account";
import { prizeOptions } from "@/lib/tournaments/winners";
import type { PrizeCategoryRow } from "@/lib/tournaments/prizes";
import { winnerDisplayName } from "./winners";

export interface PublicPrizeWinner {
  prize_id: string;
  category: string;
  placement: number | null;
  cash_cents: number | null;
  winner: { player_id: string; name: string };
}

export async function loadPublicWinners(
  tournamentId: string,
  categories: readonly PrizeCategoryRow[] | null | undefined,
): Promise<PublicPrizeWinner[]> {
  const options = prizeOptions(categories);
  if (options.length === 0) return [];

  const results = await supabaseAdmin
    .from("tournament_prizes")
    .select(
      "id, winner, player:players!winner(first_name, last_name, account:users!user_id(deleted_at))",
    )
    .eq("tournament_id", tournamentId)
    .not("winner", "is", null);
  if (results.error) {
    console.error(
      `Tournament ${tournamentId}: failed to load its winners`,
      results.error.message,
    );
    return [];
  }

  const byPrize = new Map<string, PublicPrizeWinner["winner"]>();
  for (const row of results.data ?? []) {
    if (!row.winner || hasDeletedAccount(row.player)) continue;
    byPrize.set(row.id, {
      player_id: row.winner,
      name: winnerDisplayName(row.player),
    });
  }

  return options.flatMap((o) => {
    const winner = byPrize.get(o.id);
    return winner
      ? [
          {
            prize_id: o.id,
            category: o.category,
            placement: o.placement,
            cash_cents: o.cash_cents,
            winner,
          },
        ]
      : [];
  });
}
