import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  authorizeOrgPermission,
  UUID_RE,
} from "@/app/api/v1/organizations/_lib/authorize-org";
import { tournamentInOrg } from "@/app/api/v1/organizations/_lib/tournament-in-org";
import { describeWinnerRefusal } from "@/services/prizes/winners";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: { code, message } }, { status });

async function handleDelete(
  _request: NextRequest,
  {
    params,
  }: { params: Promise<{ orgId: string; id: string; prizeId: string }> },
): Promise<NextResponse> {
  const { orgId, id, prizeId } = await params;

  const auth = await authorizeOrgPermission(orgId, "winner.update");
  if (!auth.ok) return auth.response;

  if (!UUID_RE.test(prizeId)) {
    return errorResponse("VALIDATION_ERROR", errorText("invalidPrizeId"), 400);
  }
  const missing = await tournamentInOrg(orgId, id, "Tournament winners");
  if (missing) return missing;

  const { error } = await supabaseAdmin.rpc("remove_tournament_winner", {
    p_tournament_id: id,
    p_prize_id: prizeId,
    p_removed_by: auth.userId,
  });

  if (error) {
    if (error.code === "P0002") {
      return errorResponse("NOT_FOUND", errorText("winnerNotFound"), 404);
    }
    if (error.code === "P0001") {
      console.warn(
        `Tournament winners: refused to remove the winner of prize ${prizeId}`,
        error.message,
      );
      return errorResponse(
        "WINNER_REFUSED",
        describeWinnerRefusal(error.message) ??
          "This winner can no longer be removed.",
        409,
      );
    }
    return internalErrorResponse(
      `Tournament winners: remove_tournament_winner failed for prize ${prizeId}`,
      error,
    );
  }

  return NextResponse.json({ data: { prize_id: prizeId } });
}

export const DELETE = withRequestLocale(
  withAuditContext("tournament-winner.remove", handleDelete),
);
