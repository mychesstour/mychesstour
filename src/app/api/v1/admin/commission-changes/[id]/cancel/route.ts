import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "@/services/supabase/audit-context";
import { afterResponse } from "@/lib/http/after-response";
import { sendCommissionChangeEmails } from "@/services/commission/notify";
import { cancelCommissionChange } from "@/services/commission/schedule";
import {
  commissionErrorResponse,
  fail,
  requirePlatformAdmin,
} from "../../respond";

export const runtime = "nodejs";

const CONTEXT = "POST /api/v1/admin/commission-changes/[id]/cancel";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handlePost(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return fail(400, "VALIDATION_ERROR", "Invalid commission change ID");
  }

  const admin = await requirePlatformAdmin(CONTEXT);
  if (admin.response) return admin.response;

  const result = await cancelCommissionChange({
    changeId: id,
    adminId: admin.adminId,
  });
  if (result.error) {
    return commissionErrorResponse(
      result.error,
      `${CONTEXT}: cancel_commission_change failed`,
    );
  }

  afterResponse(() => sendCommissionChangeEmails());

  return NextResponse.json({ data: result.data }, { status: 200 });
}

export const POST = withAuditContext("admin.commission.cancel", handlePost);
