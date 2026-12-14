import { supabaseAdmin } from "@/services/supabase/admin";
import type { PrizesJson } from "@/lib/tournaments/prize-funding";
import { declaredPrizeOptions, prizeKey } from "@/lib/tournaments/winners";
import { winnerDisplayName } from "./winners";

export interface PublicPrizeWinners {
  key: string;
  category: string;
  place: string | null;
  amount_cents: number;
  winners: { user_id: string; name: string }[];
}

type Name = { first_name: string | null; last_name: string | null } | null;

export async function loadPublicWinners(
  tournamentId: string,
  prizes: PrizesJson | null | undefined,
): Promise<PublicPrizeWinners[]> {
  const options = declaredPrizeOptions(prizes);
  if (options.length === 0) return [];

  const [results, awards] = await Promise.all([
    supabaseAdmin
      .from("tournament_winners")
      .select(
        "category, place, user_id, entered_at, winner:users!user_id(first_name, last_name)",
      )
      .eq("tournament_id", tournamentId),
    supabaseAdmin
      .from("prize_awards")
      .select(
        "category, place, user_id, entered_at:created_at, winner:users!user_id(first_name, last_name)",
      )
      .eq("tournament_id", tournamentId)
      .eq("approval", "approved")
      .or("status.neq.failed,forfeited_at.not.is.null"),
  ]);
  if (results.error) {
    console.error(
      `Tournament ${tournamentId}: failed to load its winners`,
      results.error.message,
    );
    return [];
  }
  if (awards.error) {
    console.error(
      `Tournament ${tournamentId}: failed to load its approved prize awards`,
      awards.error.message,
    );
    return [];
  }

  const rows: {
    category: string;
    place: string | null;
    user_id: string | null;
    entered_at: string;
    winner: Name;
  }[] = [...(results.data ?? []), ...(awards.data ?? [])].sort((a, b) =>
    a.entered_at.localeCompare(b.entered_at),
  );

  const byPrize = new Map<string, PublicPrizeWinners["winners"]>();
  for (const row of rows) {
    if (!row.user_id) continue;
    const key = prizeKey(row.category, row.place);
    const list = byPrize.get(key) ?? [];
    if (list.some((w) => w.user_id === row.user_id)) continue;
    list.push({ user_id: row.user_id, name: winnerDisplayName(row.winner) });
    byPrize.set(key, list);
  }

  return options.flatMap((o) => {
    const winners = byPrize.get(o.key);
    return winners
      ? [
          {
            key: o.key,
            category: o.category,
            place: o.place,
            amount_cents: o.amount_cents,
            winners,
          },
        ]
      : [];
  });
}
