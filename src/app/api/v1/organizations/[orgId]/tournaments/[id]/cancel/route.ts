import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getTournamentDateState } from "@/app/[locale]/tournaments/utils";
import { getTodayInTimeZone, resolveTimeZone } from "@/lib/tournaments/datetime";
import { authorizeTournamentManager } from "../_lib/authorize";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { hasDates } from "@/lib/tournaments/scheduled";
import { afterResponse } from "@/lib/http/after-response";
import { notifyAdminsOfRequest } from "@/services/tournaments/request-alerts";
import { purgeTournamentPages } from "@/services/tournaments/purge-pages";

interface CancelBody {
  reason?: unknown;
}

// Files a request to cancel a PUBLISHED tournament. This does NOT cancel the
// tournament immediately — it creates a pending cancellation request for a
// platform admin to review. The tournament only becomes 'cancelled' (and player
// refunds are queued, then fired through the gateway) once an admin approves the request
// via review_tournament_cancellation() — see the admin PATCH route.
async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeTournamentManager(
    orgId,
    id,
    "tournament.cancel",
    "cancel tournaments",
  );
  if (!auth.ok) return auth.response;

  let body: CancelBody;
  try {
    body = (await request.json()) as CancelBody;
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("cancellationReasonRequired"),
        },
      },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const { data: tournament, error: tErr } = await supabase
    .from("tournaments")
    .select("id, status, start_date, end_date, timezone")
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("tournamentNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/cancel: tErr",
      tErr,
    );
  }

  if (tournament.status !== "published" || !hasDates(tournament)) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("onlyPublishedCancellable"),
        },
      },
      { status: 409 },
    );
  }

  // "ongoing"/"completed" are date-derived, not stored on the status column — an
  // in-progress or past tournament is still `published`. Cancellation only makes
  // sense before it starts, so reject anything that isn't still upcoming.
  if (
    getTournamentDateState(
      tournament.start_date,
      tournament.end_date,
      getTodayInTimeZone(resolveTimeZone(tournament.timezone)),
    ) !== "upcoming"
  ) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("startedNotCancellable"),
        },
      },
      { status: 409 },
    );
  }

  const { data: created, error: insertError } = await supabaseAdmin
    .from("tournament_cancellation_requests")
    .insert({
      tournament_id: id,
      requested_by: auth.userId,
      reason,
    })
    .select("id, tournament_id, status, reason, requested_at")
    .single();

  if (insertError) {
    // Partial unique index (one request per tournament not rejected) → 23505.
    if (insertError.code === "23505") {
      return NextResponse.json(
        {
          error: {
            code: "CONFLICT",
            message:
              errorText("cancellationPending"),
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/cancel: insertError",
      insertError,
    );
  }

  await purgeTournamentPages(id);
  afterResponse(() => notifyAdminsOfRequest("cancellation", created.id));

  return NextResponse.json({ data: created }, { status: 201 });
}

export const POST = withRequestLocale(withAuditContext("tournament.cancel-request", handlePost));
