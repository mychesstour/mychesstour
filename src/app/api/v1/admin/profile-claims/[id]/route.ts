import { NextRequest, NextResponse } from "next/server";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/_lib/authorize";
import { afterResponse } from "@/lib/http/after-response";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  approveProfileClaim,
  rejectProfileClaim,
  type ClaimRefusal,
} from "@/services/profile-claims/claims";
import { notifyProfileClaimReviewed } from "@/services/profile-claims/notify";
import { withAuditContext } from "@/services/supabase/audit-context";

export const runtime = "nodejs";

const CONTEXT = "PATCH /api/v1/admin/profile-claims/[id]";
const MAX_REASON_LENGTH = 1000;

const REFUSALS: Record<
  ClaimRefusal,
  { code: string; message: string; status: number }
> = {
  not_found: {
    code: "NOT_FOUND",
    message: "Profile claim not found",
    status: 404,
  },
  reviewed: {
    code: "CLAIM_REVIEWED",
    message: "This claim was already reviewed. Reload the page.",
    status: 409,
  },
  not_allowed: {
    code: "CLAIM_NOT_ALLOWED",
    message:
      "This profile can't be claimed any more: it has an account or a guardian now, or the claimant closed their account. Reject the claim.",
    status: 409,
  },
  same_tournament: {
    code: "CLAIM_SAME_TOURNAMENT",
    message:
      "Both profiles have an entry in the same tournament, so they can't be merged.",
    status: 409,
  },
  files_changed: {
    code: "CLAIM_FILES_CHANGED",
    message:
      "The claimant changed their photo or OKU card just now. Approve again.",
    status: 409,
  },
  reason_required: {
    code: "VALIDATION_ERROR",
    message: "Give a reason for the rejection.",
    status: 400,
  },
  forbidden: {
    code: "FORBIDDEN",
    message: "Admin access required",
    status: 403,
  },
};

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return errorResponse("VALIDATION_ERROR", "Invalid claim ID", 400);
  }

  const admin = await authorizePlatformAdmin(
    CONTEXT,
    "platform.profile_claim.review",
  );
  if (!admin.ok) return admin.response;

  let body: { action?: unknown; review_note?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }

  const action = body?.action;
  if (action !== "approve" && action !== "reject") {
    return errorResponse(
      "VALIDATION_ERROR",
      "action must be 'approve' or 'reject'",
      400,
    );
  }
  const reviewNote =
    typeof body?.review_note === "string" ? body.review_note.trim() : "";
  if (reviewNote.length > MAX_REASON_LENGTH) {
    return errorResponse(
      "VALIDATION_ERROR",
      `The reason can't be longer than ${MAX_REASON_LENGTH} characters.`,
      400,
    );
  }

  const review = { requestId: id, adminId: admin.userId };
  const result =
    action === "approve"
      ? await approveProfileClaim(review)
      : await rejectProfileClaim({ ...review, reviewNote });
  if (!result.ok) {
    if (result.kind === "unexpected") {
      return internalErrorResponse(CONTEXT, result.error);
    }
    const { code, message, status } = REFUSALS[result.kind];
    return errorResponse(code, message, status);
  }

  afterResponse(() => notifyProfileClaimReviewed(id));

  return NextResponse.json(
    { data: { status: action === "approve" ? "approved" : "rejected" } },
    { status: 200 },
  );
}

export const PATCH = withAuditContext(
  "admin.profile_claim.review",
  handlePatch,
);
