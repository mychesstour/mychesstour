import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { parseSentinel } from "@/services/payouts/format";
import {
  notifyPrizeReturnSettlement,
  type SettlePrizeReturnResult,
} from "@/services/prizes/returns";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";
import { afterResponse } from "@/lib/http/after-response";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/prize-awards/authorize";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

const NOT_RECORDABLE: Record<string, string> = {
  settled: "This return has already been made.",
  in_flight:
    "This return was sent to CHIP in the last 15 minutes. Wait for CHIP's answer before recording it by hand.",
};

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id))
    return errorResponse("VALIDATION_ERROR", "Invalid prize return ID", 400);

  const auth = await authorizePlatformAdmin(
    "Admin prize return record",
    "platform.manage",
  );
  if (!auth.ok) return auth.response;

  let body: { reference?: unknown };
  try {
    body = (await request.json()) as { reference?: unknown };
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }
  const reference =
    typeof body.reference === "string" ? body.reference.trim() : "";
  if (!reference || reference.length > 200) {
    return errorResponse(
      "VALIDATION_ERROR",
      "Give the reference of the transfer that returned the money (up to 200 characters).",
      400,
    );
  }

  const { data, error } = await supabaseAdmin.rpc(
    "record_manual_prize_return",
    {
      p_return_id: id,
      p_admin_id: auth.userId,
      p_reference: reference,
      p_min_age: REFUND_STUCK_AFTER_INTERVAL,
    },
  );
  if (error) {
    if (error.code === "P0002")
      return errorResponse("NOT_FOUND", "Prize return not found", 404);
    const sentinel = parseSentinel(error.message);
    if (
      error.code === "P0001" &&
      sentinel?.sentinel === "PRIZE_RETURN_NOT_RECORDABLE"
    ) {
      return errorResponse(
        "NOT_RECORDABLE",
        NOT_RECORDABLE[sentinel.detail ?? ""] ??
          "This return can't be recorded.",
        409,
      );
    }
    return internalErrorResponse(
      `Admin prize return record: failed for return ${id}`,
      error,
    );
  }

  console.info(
    `Admin prize return record: admin ${auth.userId} recorded return ${id} as made outside the app`,
  );
  afterResponse(() =>
    notifyPrizeReturnSettlement(id, data as SettlePrizeReturnResult | null),
  );
  return NextResponse.json(
    { data: { return_id: id, recorded: true } },
    { status: 200 },
  );
}

export const POST = withAuditContext("admin.prize-return.record", handlePost);
