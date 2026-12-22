import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/prize-awards/authorize";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

async function handlePost(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id))
    return errorResponse("VALIDATION_ERROR", "Invalid chargeback ID", 400);

  const auth = await authorizePlatformAdmin(
    "Admin chargeback close",
    "platform.chargeback.close",
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc("close_chargeback", {
    p_chargeback_id: id,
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

  console.info(
    `Admin chargeback close: admin ${auth.userId} closed chargeback ${id} as lost`,
  );
  return NextResponse.json(
    { data: { chargeback_id: id, status: "lost" } },
    { status: 200 },
  );
}

export const POST = withAuditContext("admin.chargeback.close", handlePost);
