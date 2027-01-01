import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { executePayout } from "@/services/payouts/execute";
import { formatRinggit, parseSentinel } from "@/services/payouts/format";
import { notifyEarlyPayoutReviewed } from "@/services/payouts/notify";
import { describeEarlyPayoutProblem } from "@/services/payouts/recipient-problem";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse, inOrderAfterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";

// Approving sends the payout and both outcomes email the organization; email
// templates are read from disk.
export const runtime = "nodejs";

const ID_RE = /^[1-9]\d{0,9}$/;
const MAX_ID = 2_147_483_647;

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: { code, message } }, { status });

async function checkAdminAccess(
  supabase: Awaited<ReturnType<typeof createClient>>,
) {
  const claims = await getAuthClaims();
  if (!claims) {
    return { user: null, isAdmin: false, error: null };
  }
  const { data: isAdmin, error } = await supabase.rpc("has_global_permission", {
    p_permission: "platform.payout.review",
  });
  return { user: claims, isAdmin: !!isAdmin, error };
}

// review_payout_request's P0001 refusals. On approve it re-runs every check the
// request made, so these say what changed while it waited.
function reviewConflictMessage(message: string): string {
  const parsed = parseSentinel(message);
  switch (parsed?.sentinel) {
    case "PAYOUT_ALREADY_REVIEWED":
      return "This payout request has already been reviewed";
    case "EARLY_PAYOUT_NOT_ALLOWED":
      return `This request can't be approved now. ${describeEarlyPayoutProblem(parsed.detail.trim())}`;
    case "EARLY_PAYOUT_EXCEEDS_CAP": {
      const match = parsed.detail.match(/^(\d+) cents requested, (\d+) cents can be paid early$/);
      return match
        ? `This request is for ${formatRinggit(Number(match[1]))}, but only ${formatRinggit(Number(match[2]))} can be paid early now. Reject it so the organizer can ask again.`
        : "This request is for more than can be paid early now.";
    }
    default:
      return "This payout request has already been reviewed";
  }
}

// Admin approves or rejects an organizer's early payout request. Approve marks
// it approved and writes its transfer (review_payout_request); the money moves
// afterwards through executePayout, best-effort, because a network call can't
// run in that transaction. A send that doesn't go through leaves the transfer
// pending and safe to re-run, and the response says what happened.
async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  if (!ID_RE.test(id) || Number(id) > MAX_ID) {
    return errorResponse("VALIDATION_ERROR", "Invalid early payout request ID", 400);
  }
  const requestId = Number(id);

  const supabase = await createClient();
  const {
    user,
    isAdmin,
    error: permissionError,
  } = await checkAdminAccess(supabase);

  if (!user) {
    return errorResponse("UNAUTHORIZED", "Authentication required", 401);
  }
  if (permissionError) {
    return internalErrorResponse(
      "Admin payout review: permission check failed",
      permissionError,
    );
  }
  if (!isAdmin) {
    return errorResponse("FORBIDDEN", "Admin access required", 403);
  }

  let body: { action?: unknown; review_note?: unknown };
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }

  const { action, review_note } = body;

  if (action !== "approve" && action !== "reject") {
    return errorResponse("VALIDATION_ERROR", "action must be 'approve' or 'reject'", 400);
  }

  if (
    action === "reject" &&
    (typeof review_note !== "string" || !review_note.trim())
  ) {
    return errorResponse(
      "VALIDATION_ERROR",
      "review_note must be a non-empty string when rejecting",
      400,
    );
  }

  const { data, error } = await supabaseAdmin.rpc("review_payout_request", {
    p_request_id: requestId,
    p_reviewer_id: user.id,
    p_action: action,
    p_review_note:
      typeof review_note === "string" && review_note.trim() ? review_note.trim() : null,
  });

  if (error) {
    if (error.code === "P0002") {
      return errorResponse("NOT_FOUND", "Payout request not found", 404);
    }
    if (error.code === "P0001") {
      console.warn(`Admin payout review: refused early payout request ${id}`, error.message);
      return errorResponse("CONFLICT", reviewConflictMessage(error.message ?? ""), 409);
    }
    if (error.code === "22023") {
      // Only review_payout_request's own RAISEs use 22023 (bad action, missing
      // review note; 0187_payouts_functions.sql), and their text is written
      // for the reviewer.
      // eslint-disable-next-line no-restricted-syntax
      return errorResponse("VALIDATION_ERROR", error.message, 400);
    }
    return internalErrorResponse(
      `Admin payout review: review_payout_request failed for early payout request ${id}`,
      error,
    );
  }

  // Emails go out after the response, in the order scheduled: "approved" first,
  // then the "processed" or "failed" email of a transfer the gateway settles
  // synchronously, or the admins' budget alert.
  const outcome = await inOrderAfterResponse(async () => {
    afterResponse(() => notifyEarlyPayoutReviewed(requestId));

    const payoutId = (data as { payout_id?: string | null } | null)?.payout_id;
    // Never throws; a transient failure leaves the transfer pending.
    return action === "approve" && payoutId ? await executePayout(payoutId) : undefined;
  });
  console.info(
    `Admin payout review: admin ${user.id} ${action === "approve" ? "approved" : "rejected"} early payout request ${id}${outcome ? `: ${outcome}` : ""}`,
  );

  return NextResponse.json(
    { data: { ...(data as Record<string, unknown>), ...(outcome ? { outcome } : {}) } },
    { status: 200 },
  );
}

export const PATCH = withAuditContext("admin.payout.review", handlePatch);
