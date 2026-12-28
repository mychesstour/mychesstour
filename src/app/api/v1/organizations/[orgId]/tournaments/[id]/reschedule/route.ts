import { createClient } from "@/services/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { authorizeTournamentManager } from "../_lib/authorize";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale, type ErrorKey } from "@/i18n/api-locale";
import { countItemsOutsideDates } from "@/lib/tournaments/schedule";
import {
  addCalendarDays,
  getTodayInTimeZone,
  getTournamentDateState,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { hasPaidRegistration } from "@/services/payments/paid-registration";
import {
  latestRescheduleStart,
  rescheduleDateProblem,
  type RescheduleDateProblem,
} from "@/lib/tournaments/reschedule";
import { hasDates } from "@/lib/tournaments/scheduled";
import { afterResponse } from "@/lib/http/after-response";
import { notifyAdminsOfRequest } from "@/services/tournaments/request-alerts";

interface RescheduleBody {
  start_date?: unknown;
  end_date?: unknown;
  reason?: unknown;
}

const DATE_PROBLEM_KEYS: Record<RescheduleDateProblem, ErrorKey> = {
  invalid: "rescheduleDatesInvalid",
  end_before_start: "rescheduleEndBeforeStart",
  unchanged: "rescheduleUnchanged",
  not_future: "rescheduleNotFuture",
  too_late: "rescheduleTooLate",
};

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function failure(
  code: string,
  key: ErrorKey,
  status: number,
  values?: Record<string, string>,
) {
  return NextResponse.json(
    { error: { code, message: errorText(key, values) } },
    { status },
  );
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeTournamentManager(
    orgId,
    id,
    "tournament.reschedule",
    "reschedule tournaments",
  );
  if (!auth.ok) return auth.response;

  let body: RescheduleBody;
  try {
    body = (await request.json()) as RescheduleBody;
  } catch {
    return failure("VALIDATION_ERROR", "invalidJson", 400);
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    return failure("VALIDATION_ERROR", "rescheduleReasonRequired", 400);
  }

  const supabase = await createClient();
  const { data: tournament, error: tErr } = await supabase
    .from("tournaments")
    .select(
      "id, status, start_date, end_date, timezone, schedule:tournament_schedules(title, starts_at, ends_at)",
    )
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return failure("NOT_FOUND", "tournamentNotFound", 404);
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule: tErr",
      tErr,
    );
  }

  if (tournament.status !== "published" || !hasDates(tournament)) {
    return failure("CONFLICT", "rescheduleOnlyPublished", 409);
  }

  const today = getTodayInTimeZone(resolveTimeZone(tournament.timezone));
  if (
    getTournamentDateState(
      tournament.start_date,
      tournament.end_date,
      today,
    ) !== "upcoming"
  ) {
    return failure("CONFLICT", "rescheduleStarted", 409);
  }

  const paid = await hasPaidRegistration(id);
  if (!paid.ok) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule: paid",
      paid.error,
    );
  }
  if (!paid.paid) {
    return failure("CONFLICT", "rescheduleNotPaid", 409);
  }

  const problem = rescheduleDateProblem({
    oldStart: tournament.start_date,
    oldEnd: tournament.end_date,
    newStart: body.start_date,
    newEnd: body.end_date,
    today,
  });
  if (problem) {
    return failure("VALIDATION_ERROR", DATE_PROBLEM_KEYS[problem], 422, {
      latest: latestRescheduleStart(tournament.start_date),
    });
  }

  const spanDays = daysBetween(
    body.start_date as string,
    body.end_date as string,
  );
  if (
    countItemsOutsideDates(tournament.schedule, {
      startDate: tournament.start_date,
      endDate: addCalendarDays(tournament.start_date, spanDays),
    }) > 0
  ) {
    return failure("VALIDATION_ERROR", "rescheduleScheduleOutside", 422);
  }

  const { count: pendingCancellations, error: cancelErr } = await supabaseAdmin
    .from("tournament_cancellation_requests")
    .select("id", { count: "exact", head: true })
    .eq("tournament_id", id)
    .eq("status", "pending");
  if (cancelErr) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule: cancelErr",
      cancelErr,
    );
  }
  if ((pendingCancellations ?? 0) > 0) {
    return failure("CONFLICT", "rescheduleCancellationPending", 409);
  }

  const { count: approvedReschedules, error: approvedErr } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select("id", { count: "exact", head: true })
    .eq("tournament_id", id)
    .eq("status", "approved");
  if (approvedErr) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule: approvedErr",
      approvedErr,
    );
  }
  if ((approvedReschedules ?? 0) > 0) {
    return failure("CONFLICT", "rescheduleAlreadyUsed", 409);
  }

  const { data: created, error: insertError } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .insert({
      tournament_id: id,
      requested_by: auth.userId,
      reason,
      old_start_date: tournament.start_date,
      old_end_date: tournament.end_date,
      new_start_date: body.start_date as string,
      new_end_date: body.end_date as string,
    })
    .select(
      "id, tournament_id, status, reason, old_start_date, old_end_date, new_start_date, new_end_date, requested_at",
    )
    .single();

  if (insertError) {
    if (insertError.code === "23505") {
      return failure("CONFLICT", "reschedulePending", 409);
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule: insertError",
      insertError,
    );
  }

  afterResponse(() => notifyAdminsOfRequest("reschedule", created.id));

  return NextResponse.json({ data: created }, { status: 201 });
}

export const POST = withRequestLocale(
  withAuditContext("tournament.reschedule-request", handlePost),
);
