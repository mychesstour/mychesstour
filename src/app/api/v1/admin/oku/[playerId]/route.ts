import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { notifyOkuReviewed } from "@/services/oku/notify";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";

// Reviewing emails the player, and email templates are read from disk.
export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function checkAdminAccess(
  supabase: Awaited<ReturnType<typeof createClient>>,
) {
  const claims = await getAuthClaims();
  if (!claims) return { user: null, isAdmin: false, error: null };

  const { data: isAdmin, error } = await supabase.rpc("has_global_permission", {
    p_permission: "platform.oku.review",
  });

  return { user: claims, isAdmin: !!isAdmin, error };
}

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ playerId: string }> },
): Promise<NextResponse> {
  const { playerId } = await params;

  if (!UUID_RE.test(playerId)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid user ID" } },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const {
    user,
    isAdmin,
    error: permissionError,
  } = await checkAdminAccess(supabase);

  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  }
  if (permissionError) {
    return internalErrorResponse(
      "PATCH /api/v1/admin/oku/[playerId]: permissionError",
      permissionError,
    );
  }
  if (!isAdmin) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Admin access required" } },
      { status: 403 },
    );
  }

  let body: { action?: string; review_note?: string; document_path?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request body" } },
      { status: 400 },
    );
  }

  const { action, review_note, document_path } = body;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "action must be 'approve' or 'reject'",
        },
      },
      { status: 400 },
    );
  }
  if (
    action === "reject" &&
    (typeof review_note !== "string" || !review_note.trim())
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "review_note must be a non-empty string when rejecting",
        },
      },
      { status: 400 },
    );
  }

  if (typeof document_path !== "string" || !document_path) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "document_path is required",
        },
      },
      { status: 400 },
    );
  }

  // Guard on the row still being 'pending' so two admins can't double-review.
  const { data, error } = await supabaseAdmin
    .from("oku_verifications")
    .update({
      status: action === "approve" ? "approved" : "rejected",
      reviewed_by: user.id,
      reviewed_at: new Date().toISOString(),
      review_note: action === "reject" ? review_note!.trim() : null,
    })
    .eq("player_id", playerId)
    .eq("status", "pending")
    .eq("document_path", document_path)
    .select("player_id, status")
    .maybeSingle();

  if (error) {
    return internalErrorResponse(
      "PATCH /api/v1/admin/oku/[playerId]: error",
      error,
    );
  }
  if (!data) {
    const { data: current, error: currentError } = await supabaseAdmin
      .from("oku_verifications")
      .select("status")
      .eq("player_id", playerId)
      .maybeSingle();
    if (currentError) {
      return internalErrorResponse(
        "PATCH /api/v1/admin/oku/[playerId]: currentError",
        currentError,
      );
    }
    if (current?.status === "pending") {
      return NextResponse.json(
        {
          error: {
            code: "OKU_DOCUMENT_CHANGED",
            message:
              "The player has uploaded a new card since you opened this page. Check the new card before you review it.",
          },
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "No pending OKU submission for this user",
        },
      },
      { status: 404 },
    );
  }

  // The review is saved. Emailed after the response; best-effort, never throws.
  afterResponse(() => notifyOkuReviewed(playerId));

  return NextResponse.json({ data }, { status: 200 });
}

export const PATCH = withAuditContext("admin.oku.review", handlePatch);
