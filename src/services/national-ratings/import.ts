import {
  startOfMonth,
  toCalendarDateInTimeZone,
} from "@/lib/tournaments/datetime";
import { MCF_COUNTRY } from "@/lib/reference/mcf";
import { supabaseAdmin } from "@/services/supabase/admin";
import { fetchMcfRatingList } from "./mcf";

export interface NationalImportResult {
  listed: number;
  added: number;
  rated: number;
  dropped: number;
  skipped: number;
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

  return { ...data, skipped };
}
