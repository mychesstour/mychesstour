import {
  startOfMonth,
  toCalendarDateInTimeZone,
} from "@/lib/tournaments/datetime";
import { matchesNationalName } from "@/lib/fide/name";
import { MCF_COUNTRY } from "@/lib/reference/mcf";
import { supabaseAdmin } from "@/services/supabase/admin";
import { fetchMcfRatingList, type NationalListPlayer } from "./mcf";

const PAGE_SIZE = 1000;

export interface NationalImportResult {
  listed: number;
  added: number;
  rated: number;
  dropped: number;
  skipped: number;
  verified: number;
}

async function loadUnverifiedPlayers(country: string) {
  const players = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabaseAdmin
      .from("players")
      .select("id, first_name, last_name, national_rating_id")
      .eq("national_rating_country", country)
      .eq("national_rating_verified", false)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      throw new Error(`Unverified national ids not loaded: ${error.message}`);
    }
    players.push(...data);
    if (data.length < PAGE_SIZE) return players;
  }
}

async function verifyListedIds(
  country: string,
  listed: NationalListPlayer[],
): Promise<number> {
  const nameById = new Map(listed.map(({ id, name }) => [id, name]));
  const claims = (await loadUnverifiedPlayers(country)).flatMap(
    ({ id: player_id, first_name, last_name, national_rating_id: id }) => {
      const name = id === null ? undefined : nameById.get(id);
      return name !== undefined &&
        matchesNationalName(first_name, last_name, name)
        ? [{ player_id, id }]
        : [];
    },
  );
  if (claims.length === 0) return 0;

  const { data, error } = await supabaseAdmin.rpc("verify_national_ids", {
    p_country: country,
    p_claims: claims,
  });
  if (error) throw new Error(`National ids not verified: ${error.message}`);
  return data;
}

export async function importMcfRatings(
  importedAt: string,
): Promise<NationalImportResult> {
  const { players, skipped } = await fetchMcfRatingList();

  const { data, error } = await supabaseAdmin
    .rpc("import_national_ratings", {
      p_country: MCF_COUNTRY,
      p_month: startOfMonth(toCalendarDateInTimeZone(importedAt)),
      p_players: players.map(({ id, name, rating }) => ({ id, name, rating })),
    })
    .single();
  if (error) throw new Error(`MCF ratings not stored: ${error.message}`);

  const verified = await verifyListedIds(MCF_COUNTRY, players);
  return { ...data, skipped, verified };
}
