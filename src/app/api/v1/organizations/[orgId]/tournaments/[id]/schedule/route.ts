import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  authorizeOrgPermission,
  UUID_RE,
} from "@/app/api/v1/organizations/_lib/authorize-org";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale, type ErrorKey } from "@/i18n/api-locale";
import { PURGE_PROFILE, tournamentTag } from "@/lib/tournaments/cache-tags";
import {
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import {
  isFieldEditable,
  lockReasonKey,
  resolveEditStage,
} from "@/lib/tournaments/edit-policy";
import {
  MAX_SCHEDULE_ITEMS,
  parseScheduleItems,
  scheduleItemProblem,
  type ScheduleItemProblem,
} from "@/lib/tournaments/schedule";
import { hasDates } from "@/lib/tournaments/scheduled";

const PROBLEM_KEYS: Record<ScheduleItemProblem, ErrorKey> = {
  title: "scheduleTitleInvalid",
  times: "scheduleTimesInvalid",
  order: "scheduleEndBeforeStart",
  outside_dates: "scheduleOutsideDates",
};

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: { code, message } }, { status });

async function handlePut(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeOrgPermission(orgId, "tournament.update");
  if (!auth.ok) return auth.response;

  if (!UUID_RE.test(id)) {
    return errorResponse(
      "VALIDATION_ERROR",
      errorText("invalidTournamentId"),
      400,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "VALIDATION_ERROR",
      errorText("invalidRequestBody"),
      400,
    );
  }
  const items = parseScheduleItems((body as { items?: unknown } | null)?.items);
  if (items === "too_many") {
    return errorResponse(
      "VALIDATION_ERROR",
      errorText("scheduleTooMany", { max: MAX_SCHEDULE_ITEMS }),
      400,
    );
  }
  if (items === "invalid") {
    return errorResponse(
      "VALIDATION_ERROR",
      errorText("invalidRequestBody"),
      400,
    );
  }

  const { data: tournament, error } = await supabaseAdmin
    .from("tournaments")
    .select("status, slug, start_date, end_date, timezone")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) {
    return internalErrorResponse(
      `Schedule: failed to load tournament ${id}`,
      error,
    );
  }
  if (!tournament) {
    return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
  }

  const timeZone = resolveTimeZone(tournament.timezone);
  const stage = resolveEditStage({
    status: tournament.status,
    startDate: tournament.start_date,
    endDate: tournament.end_date,
    today: getTodayInTimeZone(timeZone),
    hasPaidRegistration: false,
  });
  if (!isFieldEditable("schedule", stage)) {
    const key = lockReasonKey(stage) ?? "lockOngoing";
    return errorResponse("CONFLICT", errorText(key), 409);
  }

  const dates = hasDates(tournament)
    ? {
        startDate: tournament.start_date,
        endDate: tournament.end_date,
        timeZone,
      }
    : null;
  for (const item of items) {
    const problem = dates ? scheduleItemProblem(item, dates) : "outside_dates";
    if (problem) {
      return errorResponse(
        "VALIDATION_ERROR",
        errorText(PROBLEM_KEYS[problem], { title: item.title || "—" }),
        422,
      );
    }
  }

  const { error: saveError } = await supabaseAdmin.rpc(
    "replace_tournament_schedule",
    {
      p_tournament_id: id,
      p_items: items,
    },
  );
  if (saveError) {
    if (
      saveError.code === "P0001" &&
      saveError.message.startsWith("SCHEDULE_LOCKED")
    ) {
      return errorResponse("CONFLICT", errorText("lockOngoing"), 409);
    }
    if (
      saveError.code === "P0001" &&
      saveError.message.startsWith("SCHEDULE_INVALID")
    ) {
      return errorResponse(
        "VALIDATION_ERROR",
        errorText("scheduleInvalid"),
        422,
      );
    }
    return internalErrorResponse(
      `Schedule: failed to save for tournament ${id}`,
      saveError,
    );
  }

  if (tournament.slug)
    revalidateTag(tournamentTag(tournament.slug), PURGE_PROFILE);

  return NextResponse.json({ data: items });
}

export const PUT = withRequestLocale(
  withAuditContext("tournament.schedule-set", handlePut),
);
