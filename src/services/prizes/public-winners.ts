import { createAnonClient } from "@/services/supabase/anon";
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

  const results = await createAnonClient().rpc("public_tournament_winners", {
    p_tournament_id: tournamentId,
  });
  if (results.error) {
    console.error(
      `Tournament ${tournamentId}: failed to load its winners`,
      results.error.message,
    );
    return [];
  }

  const byPrize = new Map(
    results.data.map((row): [string, PublicPrizeWinner["winner"]] => [
      row.prize_id,
      { player_id: row.player_id, name: winnerDisplayName(row) },
    ]),
  );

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
