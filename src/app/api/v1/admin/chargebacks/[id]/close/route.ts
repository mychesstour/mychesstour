import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { purgeTournamentPages } from "@/services/tournaments/purge-pages";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  authorizePlatformAdmin,
  errorResponse,
} from "@/app/api/v1/admin/_lib/authorize";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

const ID_RE = /^[1-9]\d{0,9}$/;
const MAX_ID = 2_147_483_647;

async function handlePost(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!ID_RE.test(id) || Number(id) > MAX_ID)
    return errorResponse("VALIDATION_ERROR", "Invalid chargeback ID", 400);
  const chargebackId = Number(id);

  const auth = await authorizePlatformAdmin(
    "Admin chargeback close",
    "platform.chargeback.close",
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc("close_chargeback", {
    p_chargeback_id: chargebackId,
    p_admin_id: auth.userId,
  });
  if (error) {
    return internalErrorResponse(
      `Admin chargeback close: failed for chargeback ${id}`,
      error,
    );
  }
  if (data === "not_found")
    return errorResponse("NOT_FOUND", "Chargeback not found", 404);
  if (data === "not_open")
    return errorResponse(
      "NOT_OPEN",
      "This chargeback has already been resolved.",
      409,
    );

  const { data: chargeback } = await supabaseAdmin
    .from("chargebacks")
    .select("tournament_id")
    .eq("id", chargebackId)
    .maybeSingle();
  if (chargeback) await purgeTournamentPages(chargeback.tournament_id);

  console.info(
    `Admin chargeback close: admin ${auth.userId} closed chargeback ${id} as lost`,
  );
  return NextResponse.json(
    { data: { chargeback_id: chargebackId, status: "lost" } },
    { status: 200 },
  );
}

export const POST = withAuditContext("admin.chargeback.close", handlePost);
