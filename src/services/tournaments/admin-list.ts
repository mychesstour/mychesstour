import { escapeLike } from "@/lib/text/escape-like";
import { loadParticipantCounts } from "@/services/registrations/participant-counts";
import { supabaseAdmin } from "@/services/supabase/admin";
import type { Enums } from "@/services/supabase/database";

export const ADMIN_TOURNAMENTS_PAGE_SIZE = 20;

const RANGE_NOT_SATISFIABLE = "PGRST103";

export type TournamentStatus = Enums<"tournament_status">;

export interface AdminTournament {
  id: string;
  name: string;
  organization_name: string | null;
  start_date: string | null;
  status: TournamentStatus;
  current_participants: number;
  max_participants: number | null;
}

export interface AdminTournamentFilters {
  query: string;
  status: TournamentStatus | null;
  page: number;
}

export type AdminTournamentList =
  | { kind: "ok"; tournaments: AdminTournament[]; total: number }
  | { kind: "past_end" }
  | { kind: "error" };

export async function loadAdminTournaments({
  query,
  status,
  page,
}: AdminTournamentFilters): Promise<AdminTournamentList> {
  const from = (page - 1) * ADMIN_TOURNAMENTS_PAGE_SIZE;

  let request = supabaseAdmin
    .from("tournaments")
    .select(
      "id, name, start_date, status, max_participants, organizer:organizations!organization_id(name)",
      { count: "exact" },
    );
  if (query) request = request.ilike("name", `%${escapeLike(query)}%`);
  if (status) request = request.eq("status", status);

  const { data, count, error } = await request
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + ADMIN_TOURNAMENTS_PAGE_SIZE - 1);

  if (error?.code === RANGE_NOT_SATISFIABLE) return { kind: "past_end" };
  if (error) {
    console.error("loadAdminTournaments: failed to list tournaments", error);
    return { kind: "error" };
  }
  if (data.length === 0 && page > 1) return { kind: "past_end" };

  const { counts, error: countsError } = await loadParticipantCounts(
    data.filter((t) => t.status !== "cancelled").map((t) => t.id),
  );
  if (countsError) {
    console.error(
      "loadAdminTournaments: failed to count participants",
      countsError,
    );
    return { kind: "error" };
  }

  return {
    kind: "ok",
    total: count ?? data.length,
    tournaments: data.map((t) => ({
      id: t.id,
      name: t.name,
      organization_name: t.organizer?.name ?? null,
      start_date: t.start_date,
      status: t.status,
      current_participants: counts[t.id] ?? 0,
      max_participants: t.max_participants,
    })),
  };
}
