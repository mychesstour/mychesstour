import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  authorizePlatformAdmin,
  errorResponse,
} from "@/app/api/v1/admin/_lib/authorize";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import { parseSentinel } from "@/services/payouts/format";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import {
  notifyRescheduleReviewers,
  notifyRescheduledPlayers,
} from "@/services/reschedules/notify";

const CONTEXT = "PATCH /api/v1/admin/tournament-reschedules/[id]";
const ID_RE = /^[1-9]\d{0,9}$/;
const MAX_ID = 2_147_483_647;

const NOT_ALLOWED_MESSAGES: Record<string, string> = {
  tournament_not_published:
    "The tournament is no longer published, so it can't be rescheduled.",
  tournament_started:
    "The tournament has already started, so it can't be rescheduled.",
  dates_changed:
    "The tournament's dates changed after this request was filed. Reject it and ask the organizer to file a new one.",
  new_start_not_future:
    "The requested start date has already passed. Reject the request so the organizer can choose new dates.",
  new_start_too_late:
    "The requested start date is more than 6 months after the original start.",
  schedule_outside_dates:
    "The tournament's schedule has items that don't fit in the new dates. Reject the request and ask the organizer to change the schedule first.",
};

interface ReviewResult {
  id: number;
  tournament_id: string;
  status: "approved" | "rejected";
  choice_deadline?: string;
}

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  if (!ID_RE.test(id) || Number(id) > MAX_ID) {
    return errorResponse("VALIDATION_ERROR", "Invalid request ID", 400);
  }
  const requestId = Number(id);

  const auth = await authorizePlatformAdmin(
    CONTEXT,
    "platform.tournament_reschedule.review",
  );
  if (!auth.ok) return auth.response;

  let body: { action?: unknown; review_note?: unknown };
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }

  const { action } = body;
  if (action !== "approve" && action !== "reject") {
    return errorResponse(
      "VALIDATION_ERROR",
      "action must be 'approve' or 'reject'",
      400,
    );
  }
  const rejectionReason =
    typeof body.review_note === "string" ? body.review_note.trim() : "";
  if (action === "reject" && !rejectionReason) {
    return errorResponse(
      "VALIDATION_ERROR",
      "review_note must be a non-empty string when rejecting",
      400,
    );
  }

  const { data: requestRow, error: loadError } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select(
      "reason, old_start_date, old_end_date, new_start_date, new_end_date, tournament:tournaments!inner(id, slug, name, timezone, organization_id)",
    )
    .eq("id", requestId)
    .maybeSingle();

  if (loadError) return internalErrorResponse(`${CONTEXT}: load`, loadError);
  if (!requestRow) {
    return errorResponse("NOT_FOUND", "Reschedule request not found", 404);
  }

  const { data, error } = await supabaseAdmin.rpc(
    "review_tournament_reschedule",
    {
      p_request_id: requestId,
      p_reviewer_id: auth.userId,
      p_action: action,
      p_review_note: action === "reject" ? rejectionReason : null,
    },
  );

  if (error) {
    if (error.code === "P0002") {
      return errorResponse("NOT_FOUND", "Reschedule request not found", 404);
    }
    const sentinel = parseSentinel(error.message);
    if (
      error.code === "P0001" &&
      sentinel?.sentinel === "RESCHEDULE_BLOCKED_BY_PAYOUT"
    ) {
      return errorResponse(
        "PAYOUT_ALREADY_SENT",
        "A payout to the organizer has been sent or is being sent, so refunds might not be covered. Recover or wait for the payout before approving.",
        409,
      );
    }
    if (
      error.code === "P0001" &&
      sentinel?.sentinel === "RESCHEDULE_NOT_ALLOWED"
    ) {
      return errorResponse(
        "CONFLICT",
        NOT_ALLOWED_MESSAGES[sentinel.detail] ??
          "This request can no longer be approved.",
        409,
      );
    }
    if (error.code === "P0001") {
      return errorResponse(
        "CONFLICT",
        "This reschedule request has already been reviewed",
        409,
      );
    }
    return internalErrorResponse(`${CONTEXT}: review`, error);
  }

  const result = data as unknown as ReviewResult;
  const tournament = requestRow.tournament;
  const dates = {
    oldStart: requestRow.old_start_date,
    oldEnd: requestRow.old_end_date,
    newStart: requestRow.new_start_date,
    newEnd: requestRow.new_end_date,
    timeZone: resolveTimeZone(tournament.timezone),
  };

  if (action === "approve") {
    revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
    if (tournament.slug)
      revalidateTag(tournamentTag(tournament.slug), PURGE_PROFILE);
    const choiceDeadline = result.choice_deadline ?? "";
    afterResponse(() =>
      notifyRescheduledPlayers(requestId, {
        tournamentName: tournament.name,
        dates,
        choiceDeadline,
        reason: requestRow.reason,
      }),
    );
  }

  const organizationId = tournament.organization_id;
  if (organizationId) {
    afterResponse(() =>
      notifyRescheduleReviewers(organizationId, {
        tournamentName: tournament.name,
        approved: action === "approve",
        dates,
        choiceDeadline: result.choice_deadline ?? null,
        rejectionReason: action === "reject" ? rejectionReason : undefined,
      }),
    );
  }

  return NextResponse.json({ data: result }, { status: 200 });
}

export const PATCH = withAuditContext(
  "admin.tournament-reschedule.review",
  handlePatch,
);
