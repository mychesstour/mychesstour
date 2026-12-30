import {
  startOfMonth,
  toCalendarDateInTimeZone,
} from "@/lib/tournaments/datetime";
import { matchesNationalName } from "@/lib/fide/name";
import { MCF_COUNTRY } from "@/lib/reference/national-ratings";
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

async function loadUnverifiedIds(country: string) {
  const ids = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabaseAdmin
      .from("player_national_rating_ids")
      .select(
        "player_id, national_rating_id, player:players(first_name, last_name)",
      )
      .eq("country", country)
      .eq("verified", false)
      .order("player_id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      throw new Error(
        `Unverified national rating ids not loaded: ${error.message}`,
      );
    }
    ids.push(...data);
    if (data.length < PAGE_SIZE) return ids;
  }
}

async function verifyListedIds(
  country: string,
  listed: NationalListPlayer[],
): Promise<number> {
  const nameById = new Map(listed.map(({ id, name }) => [id, name]));
  const claims = (await loadUnverifiedIds(country)).flatMap(
    ({ player_id, national_rating_id: id, player }) => {
      const name = nameById.get(id);
      return name !== undefined &&
        matchesNationalName(player.first_name, player.last_name, name)
        ? [{ player_id, id }]
        : [];
    },
  );
  if (claims.length === 0) return 0;

  const { data, error } = await supabaseAdmin.rpc(
    "verify_national_rating_ids",
    {
      p_country: country,
      p_claims: claims,
    },
  );
  if (error)
    throw new Error(`National rating ids not verified: ${error.message}`);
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
