import { NextRequest, NextResponse } from "next/server";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/_lib/authorize";
import { afterResponse } from "@/lib/http/after-response";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { isPricingPlan } from "@/lib/reference/pricing-plan";
import { notifyPricingPlanChanged } from "@/services/organizations/notify";
import { changeOrganizationPlan } from "@/services/organizations/pricing-plan";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

const CONTEXT = "POST /api/v1/admin/organizations/[id]/pricing-plan";
const MAX_REASON_LENGTH = 1000;

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return errorResponse("VALIDATION_ERROR", "Invalid organization ID", 400);
  }

  const admin = await authorizePlatformAdmin(
    CONTEXT,
    "platform.org_pricing_plan.update",
  );
  if (!admin.ok) return admin.response;

  let body: { plan?: unknown; reason?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }

  const plan = body?.plan;
  if (!isPricingPlan(plan)) {
    return errorResponse("VALIDATION_ERROR", "Choose a pricing plan.", 400);
  }
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    return errorResponse(
      "VALIDATION_ERROR",
      "Give a reason for the change.",
      400,
    );
  }
  if (reason.length > MAX_REASON_LENGTH) {
    return errorResponse(
      "VALIDATION_ERROR",
      `The reason can't be longer than ${MAX_REASON_LENGTH} characters.`,
      400,
    );
  }

  const result = await changeOrganizationPlan({
    adminId: admin.userId,
    organizationId: id,
    plan,
    reason,
  });
  if (!result.ok) {
    switch (result.kind) {
      case "forbidden":
        return errorResponse("FORBIDDEN", "Admin access required", 403);
      case "invalid":
        return errorResponse(
          "VALIDATION_ERROR",
          "Choose a pricing plan and give a reason.",
          400,
        );
      case "not_found":
        return errorResponse(
          "NOT_FOUND",
          "Approved organization not found",
          404,
        );
      case "unchanged":
        return errorResponse(
          "PLAN_UNCHANGED",
          "The organization is already on that plan.",
          409,
        );
      default:
        return internalErrorResponse(CONTEXT, result.error);
    }
  }

  afterResponse(() => notifyPricingPlanChanged(id, plan));

  return NextResponse.json({ data: { plan } }, { status: 200 });
}

export const POST = withAuditContext(
  "admin.org_pricing_plan.update",
  handlePost,
);
