import type { AgeCutoff } from "@/lib/tournaments/age-cutoff";
import {
  ENTRY_FEE_COLUMNS,
  sortedEntryFees,
  type EntryFee,
} from "@/lib/tournaments/entry-fees";
import { supabaseAdmin } from "@/services/supabase/admin";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { isArchived, listedEndDateFloor } from "@/lib/tournaments/listing";
import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withRequestLocale } from "@/i18n/api-locale";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";
import { restrictionsOf } from "@/lib/tournaments/restrictions";

interface TournamentRow {
  id: string;
  slug: string;
  organization_id: string;
  name: string;
  venue_name: string;
  venue_state: string;
  timezone: string;
  start_date: string;
  end_date: string;
  time_control_category: string | null;
  rounds: number | null;
  format: string | null;
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
  is_fide_rated: boolean;
  is_national_rated: boolean;
  entry_fees: EntryFee[];
  max_rating: number | null;
  min_age: number | null;
  max_age: number | null;
  age_cutoff: AgeCutoff | null;
  nationality: string | null;
  gender: "male" | "female" | null;
  max_participants: number | null;
  status: string;
}

interface ParticipantCount {
  tournament_id: string;
  count: number;
}

async function handleGet() {
  const now = new Date();
  const { data: found, error } = await supabaseAdmin
    .from("tournaments")
    .select(
      `id, slug, organization_id, name, venue_name, venue_state, timezone,
      start_date, end_date, time_control_category, rounds, format, base_minutes, increment_seconds, delay_seconds, is_fide_rated, is_national_rated,
      max_rating, min_age, max_age, age_cutoff, nationality, gender, max_participants, status,
      entry_fees:tournament_entry_fees(${ENTRY_FEE_COLUMNS})`,
    )
    .eq("status", "published")
    .gte("end_date", listedEndDateFloor(now))
    .order("start_date", { ascending: true });

  if (error) {
    return internalErrorResponse(
      "GET /api/v1/tournaments: error",
      error,
    );
  }

  const rows = (found as TournamentRow[]).filter((t) => !isArchived(t, now));

  const participantCounts: Record<string, number> = {};
  const ids = rows.map((t) => t.id);

  if (ids.length > 0) {
    const { data: countsData } = await supabaseAdmin.rpc(
      "get_participant_counts",
      { tournament_ids: ids },
    );
    if (countsData) {
      for (const row of countsData as ParticipantCount[]) {
        participantCounts[row.tournament_id] = row.count;
      }
    }
  }

  const data = rows.map((t) => {
    return {
      id: t.id,
      slug: t.slug,
      organization_id: t.organization_id,
      name: t.name,
      venue: {
        name: t.venue_name,
        state: t.venue_state,
      },
      timezone: resolveTimeZone(t.timezone),
      start_date: t.start_date,
      end_date: t.end_date,
      format: formatOf(t),
      time_control: timeControlOf(t),
      is_fide_rated: t.is_fide_rated,
      is_national_rated: t.is_national_rated,
      entry_fees: sortedEntryFees(t.entry_fees),
      restrictions: restrictionsOf(t),
      max_participants: t.max_participants,
      current_participants: participantCounts[t.id] ?? 0,
      status: t.status,
    };
  });

  return NextResponse.json({ data });
}

export const GET = withRequestLocale(handleGet);
