import { createAnonClient } from "@/services/supabase/anon";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import {
  ARCHIVE_PAGE_SIZE,
  type ArchiveFilters,
  type ArchivePage,
} from "@/lib/tournaments/archive-filters";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";

export async function searchArchivedTournaments(
  filters: ArchiveFilters,
): Promise<{ data: ArchivePage } | { error: unknown }> {
  const { data, error } = await createAnonClient().rpc(
    "search_archived_tournaments",
    {
      p_query: filters.q || undefined,
      p_state: filters.state || undefined,
      p_format: filters.format || undefined,
      p_year: filters.year ?? undefined,
      p_limit: ARCHIVE_PAGE_SIZE,
      p_offset: (filters.page - 1) * ARCHIVE_PAGE_SIZE,
    },
  );
  if (error) return { error };

  const rows = data ?? [];
  const total = rows[0]?.total_count ?? 0;
  return {
    data: {
      tournaments: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        venue: {
          name: r.venue_name,
          state: r.venue_state,
          country: r.venue_country,
        },
        timezone: resolveTimeZone(r.timezone),
        start_date: r.start_date,
        end_date: r.end_date,
        format: formatOf(r),
        time_control: timeControlOf(r),
        is_fide_rated: r.is_fide_rated,
        is_national_rated: r.is_national_rated,
        organization_name: r.organization_name ?? null,
      })),
      total,
      page: filters.page,
      pageCount: Math.max(1, Math.ceil(total / ARCHIVE_PAGE_SIZE)),
    },
  };
}
