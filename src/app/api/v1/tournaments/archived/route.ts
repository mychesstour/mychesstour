import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { NOINDEX_HEADER } from "@/lib/seo/indexing";
import { withRequestLocale } from "@/i18n/api-locale";
import { parseArchiveFilters } from "@/lib/tournaments/archive-filters";
import { searchArchivedTournaments } from "@/services/tournaments/archive";

async function handleGet(request: NextRequest) {
  const filters = parseArchiveFilters(request.nextUrl.searchParams);
  const result = await searchArchivedTournaments(filters);
  if ("error" in result) {
    return internalErrorResponse(
      "GET /api/v1/tournaments/archived: error",
      result.error,
    );
  }
  const { tournaments, total, page, pageCount } = result.data;
  return NextResponse.json(
    { data: tournaments, page, page_count: pageCount, total },
    { headers: { "X-Robots-Tag": NOINDEX_HEADER } },
  );
}

export const GET = withRequestLocale(handleGet);
