import { Constants } from "@/services/supabase/database";
import type { AdminTournamentFilters } from "@/services/tournaments/admin-list";

const MAX_QUERY_LENGTH = 100;

export const TOURNAMENT_STATUSES = Constants.public.Enums.tournament_status;

export type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? "";

export function parseFilters(params: SearchParams): AdminTournamentFilters {
  const status = first(params.status);
  const page = first(params.page);
  return {
    query: first(params.q).trim().slice(0, MAX_QUERY_LENGTH),
    status: TOURNAMENT_STATUSES.find((value) => value === status) ?? null,
    page: /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1,
  };
}

export function listHref({
  query,
  status,
  page,
}: AdminTournamentFilters): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const search = params.toString();
  return search ? `/admin/tournaments?${search}` : "/admin/tournaments";
}
