import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  authorizeOrgPermission,
  UUID_RE,
} from "@/app/api/v1/organizations/_lib/authorize-org";
import { tournamentInOrg } from "@/app/api/v1/organizations/_lib/tournament-in-org";
import {
  describeWinnerRefusal,
  listTournamentWinners,
} from "@/services/prizes/winners";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

const CONTEXT = "Tournament winners";

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: { code, message } }, { status });

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeOrgPermission(orgId, "tournament.view");
  if (!auth.ok) return auth.response;
  const missing = await tournamentInOrg(orgId, id, CONTEXT);
  if (missing) return missing;

  const result = await listTournamentWinners(id);
  if (!result.ok) {
    return internalErrorResponse(
      `Tournament winners: failed to list the winners of ${id}`,
      result.error,
    );
  }
  return NextResponse.json({ data: { winners: result.winners } });
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeOrgPermission(orgId, "tournament.edit");
  if (!auth.ok) return auth.response;

  let body: { player_id?: unknown; category?: unknown; place?: unknown };
  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "VALIDATION_ERROR",
      errorText("invalidRequestBody"),
      400,
    );
  }

  if (typeof body.player_id !== "string" || !UUID_RE.test(body.player_id)) {
    return errorResponse(
      "VALIDATION_ERROR",
      "player_id must be a valid ID",
      400,
    );
  }
  const category =
    typeof body.category === "string" ? body.category.trim() : "";
  if (!category || category.length > 255) {
    return errorResponse("VALIDATION_ERROR", "category is required", 400);
  }
  if (
    body.place !== undefined &&
    body.place !== null &&
    typeof body.place !== "string"
  ) {
    return errorResponse("VALIDATION_ERROR", "place must be text or null", 400);
  }
  const place =
    typeof body.place === "string" && body.place.trim()
      ? body.place.trim()
      : null;
  if (place && place.length > 50) {
    return errorResponse(
      "VALIDATION_ERROR",
      "place must be 50 characters or fewer",
      400,
    );
  }

  const missing = await tournamentInOrg(orgId, id, CONTEXT);
  if (missing) return missing;

  const { data, error } = await supabaseAdmin.rpc("record_tournament_winner", {
    p_tournament_id: id,
    p_category: category,
    p_place: place,
    p_player_id: body.player_id,
    p_entered_by: auth.userId,
  });

  if (error) {
    if (error.code === "23505") {
      return errorResponse("ALREADY_RECORDED", errorText("alreadyWinner"), 409);
    }
    if (error.code === "P0001") {
      console.warn(
        `Tournament winners: refused a winner for tournament ${id}`,
        error.message,
      );
      return errorResponse(
        "WINNER_REFUSED",
        describeWinnerRefusal(error.message) ?? errorText("winnerNotAllowed"),
        409,
      );
    }
    if (error.code === "P0002") {
      return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
    }
    return internalErrorResponse(
      `Tournament winners: record_tournament_winner failed for ${id}`,
      error,
    );
  }

  return NextResponse.json({ data: { id: data as string } }, { status: 201 });
}

export const POST = withRequestLocale(
  withAuditContext("tournament-winner.record", handlePost),
);
export const GET = withRequestLocale(handleGet);
