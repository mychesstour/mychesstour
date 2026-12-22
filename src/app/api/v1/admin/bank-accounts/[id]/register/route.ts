import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { registerOrganizationBankAccount } from "@/services/payouts/bank-account";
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
    return errorResponse("VALIDATION_ERROR", "Invalid bank account ID", 400);

  const auth = await authorizePlatformAdmin(
    "Admin bank account register",
    "platform.bank_account.register",
  );
  if (!auth.ok) return auth.response;

  const { data: row, error } = await supabaseAdmin
    .from("organization_bank_accounts")
    .select(
      "id, status, is_active, organization:organizations(approval_status)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) {
    return internalErrorResponse(
      `Admin bank account register: failed to load ${id}`,
      error,
    );
  }
  if (!row) return errorResponse("NOT_FOUND", "Bank account not found", 404);
  if (row.organization?.approval_status !== "approved") {
    return errorResponse(
      "NOT_APPROVED",
      "The organization isn't approved, so its account isn't registered yet.",
      409,
    );
  }
  if (!row.is_active || row.status !== "pending") {
    return errorResponse(
      "NOT_PENDING",
      "This account isn't waiting for verification.",
      409,
    );
  }

  const outcome = await registerOrganizationBankAccount(id, {
    alertOnLowBalance: false,
  });
  console.info(
    `Admin bank account register: admin ${auth.userId} retried ${id}: ${outcome}`,
  );
  return NextResponse.json({ data: { outcome } }, { status: 200 });
}

export const POST = withAuditContext("admin.bank-account.register", handlePost);
