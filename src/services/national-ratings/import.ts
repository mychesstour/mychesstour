import crypto from "node:crypto";
import {
  startOfMonth,
  toCalendarDateInTimeZone,
} from "@/lib/tournaments/datetime";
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
  removed: number;
}

export function nationalIdHash(country: string, id: number): string {
  const key = process.env.IDENTITY_HASH_KEY;
  if (!key) {
    throw new Error(
      "IDENTITY_HASH_KEY must be configured to recognise removed national players",
    );
  }
  return crypto
    .createHmac("sha256", key)
    .update(`${country}:${id}`)
    .digest("hex");
}

async function loadRemovedHashes(country: string): Promise<Set<string>> {
  const hashes = new Set<string>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabaseAdmin
      .from("removed_national_players")
      .select("id_hash")
      .eq("country", country)
      .order("id_hash")
      .range(from, from + PAGE_SIZE - 1);
    if (error) {
      throw new Error(`Removed national players not loaded: ${error.message}`);
    }
    for (const row of data) hashes.add(row.id_hash);
    if (data.length < PAGE_SIZE) return hashes;
  }
}

async function withoutRemovedPlayers(
  country: string,
  players: NationalListPlayer[],
): Promise<NationalListPlayer[]> {
  const removed = await loadRemovedHashes(country);
  if (removed.size === 0) return players;
  return players.filter(
    (player) => !removed.has(nationalIdHash(country, player.id)),
  );
}

export async function importMcfRatings(
  importedAt: string,
): Promise<NationalImportResult> {
  const list = await fetchMcfRatingList();
  const players = await withoutRemovedPlayers(MCF_COUNTRY, list.players);

  const { data, error } = await supabaseAdmin
    .rpc("import_national_ratings", {
      p_country: MCF_COUNTRY,
      p_month: startOfMonth(toCalendarDateInTimeZone(importedAt)),
      p_players: players.map(({ id, name, rating }) => ({ id, name, rating })),
    })
    .single();
  if (error) throw new Error(`MCF ratings not stored: ${error.message}`);

  return {
    ...data,
    skipped: list.skipped,
    removed: list.players.length - players.length,
  };
}
