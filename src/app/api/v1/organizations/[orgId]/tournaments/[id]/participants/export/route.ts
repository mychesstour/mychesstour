import { createClient } from "@/services/supabase/server";
import { loadRoster } from "@/services/registrations/roster";
import { authorizeTournamentManager } from "../../_lib/authorize";
import { toXlsx } from "@/lib/export/spreadsheet";
import { swissManagerRows } from "@/lib/export/swiss-manager";
import { slugify } from "@/lib/tournaments/slugs";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { NextRequest, NextResponse } from "next/server";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";
import {
  formatCalendarDate,
  getTodayInTimeZone,
} from "@/lib/tournaments/datetime";
import { lastExportDay, resultsWindow } from "@/lib/tournaments/winners";

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeTournamentManager(
    orgId,
    id,
    "registration.export",
    "export participants",
  );
  if (!auth.ok) return auth.response;

  const supabase = await createClient();
  const { data: tournament, error: tErr } = await supabase
    .from("tournaments")
    .select(
      "id, name, slug, time_control_category, venue_country, end_date, timezone",
    )
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return NextResponse.json(
        {
          error: {
            code: "NOT_FOUND",
            message: errorText("tournamentNotFound"),
          },
        },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/tournaments/[id]/participants/export: tErr",
      tErr,
    );
  }

  const { end_date: endDate, timezone } = tournament;
  if (
    endDate &&
    resultsWindow(endDate, getTodayInTimeZone(timezone)).state === "final"
  ) {
    return NextResponse.json(
      {
        error: {
          code: "PARTICIPANT_EXPORT_CLOSED",
          message: errorText("participantExportClosed", {
            date: formatCalendarDate(
              lastExportDay(endDate),
              undefined,
              apiLocale(),
            ),
          }),
        },
      },
      { status: 403 },
    );
  }

  const roster = await loadRoster(
    id,
    tournament.time_control_category,
    tournament.venue_country,
  );
  if (!roster.ok) {
    return internalErrorResponse(
      `GET /api/v1/organizations/[orgId]/tournaments/[id]/participants/export: ${roster.context}`,
      roster.error,
    );
  }

  const filename = `${slugify(tournament.slug ?? tournament.name)}-participants.xlsx`;
  const body = toXlsx(swissManagerRows(roster.entries), "Participants");

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export const GET = withRequestLocale(handleGet);
