import { NextResponse } from "next/server";
import { firePrizeReturn } from "@/services/prizes/returns";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/prize-awards/authorize";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

async function handlePost(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id))
    return errorResponse("VALIDATION_ERROR", "Invalid prize return ID", 400);

  const auth = await authorizePlatformAdmin(
    "Admin prize return re-fire",
    "platform.manage",
  );
  if (!auth.ok) return auth.response;

  const outcome = await firePrizeReturn(id, { reconcile: true });
  console.info(
    `Admin prize return re-fire: admin ${auth.userId} re-fired return ${id}: ${outcome}`,
  );
  if (outcome === "not_found")
    return errorResponse("NOT_FOUND", "Prize return not found", 404);
  return NextResponse.json(
    { data: { return_id: id, outcome } },
    { status: 200 },
  );
}

export const POST = withAuditContext("admin.prize-return.refire", handlePost);
