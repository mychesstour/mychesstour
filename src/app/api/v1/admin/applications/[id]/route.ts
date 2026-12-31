import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { registerActiveOrganizationBankAccount } from "@/services/payouts/bank-account";
import { notifyApplicationReviewed } from "@/services/organizations/notify";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse, inOrderAfterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import {
  APPLICATIONS_EMBED,
  latestApplication,
} from "@/services/organizations/application";

// Reviewing emails the applicant, and email templates are read from disk.
export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function checkAdminAccess(
  supabase: Awaited<ReturnType<typeof createClient>>,
  permission: string,
) {
  const claims = await getAuthClaims();

  if (!claims) {
    return { user: null, isAdmin: false, error: null };
  }

  const { data: isAdmin, error } = await supabase.rpc("has_global_permission", {
    p_permission: permission,
  });

  return { user: claims, isAdmin: !!isAdmin, error };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: "Invalid application ID" },
      },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const {
    user,
    isAdmin,
    error: permissionError,
  } = await checkAdminAccess(supabase, "platform.org_application.read");

  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  }

  if (permissionError) {
    return internalErrorResponse(
      "GET /api/v1/admin/applications/[id]: permissionError",
      permissionError,
    );
  }

  if (!isAdmin) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Admin access required" } },
      { status: 403 },
    );
  }

  const { data, error } = await supabaseAdmin
    .from("organizations")
    .select(
      `id, name, description, links, email, phone, created_at,
       ${APPLICATIONS_EMBED},
       applicant:users!created_by(
         id, email, created_at,
         players!user_id(first_name, last_name, fide_id, fide_rating_verified, fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title))
       )`,
    )
    .eq("id", id)
    .is("deleted_at", null)
    .single();

  if (error) {
    if (error.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Application not found" } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "GET /api/v1/admin/applications/[id]: error",
      error,
    );
  }

  const { data: matches, error: matchesError } = await supabaseAdmin.rpc(
    "organizations_sharing_registration_number",
    { p_org_id: id },
  );
  if (matchesError) {
    return internalErrorResponse(
      "GET /api/v1/admin/applications/[id]: matchesError",
      matchesError,
    );
  }

  const { applications, ...org } = data;
  const application = latestApplication(applications);
  return NextResponse.json(
    {
      data: {
        ...org,
        past_tournament_refs: application?.past_tournament_refs ?? null,
        status: application?.status ?? "pending",
        review_note:
          application?.status === "rejected" ? application.review_note : null,
        reviewed_at: application?.reviewed_at ?? null,
        registration_number_matches: matches,
      },
    },
    { status: 200 },
  );
}

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: "Invalid application ID" },
      },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const {
    user,
    isAdmin,
    error: permissionError,
  } = await checkAdminAccess(supabase, "platform.org_application.review");

  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  }

  if (permissionError) {
    return internalErrorResponse(
      "PATCH /api/v1/admin/applications/[id]: permissionError",
      permissionError,
    );
  }

  if (!isAdmin) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Admin access required" } },
      { status: 403 },
    );
  }

  let body: {
    action: string;
    review_note?: string;
    sports_body_verified?: boolean;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request body" } },
      { status: 400 },
    );
  }

  const { action, review_note, sports_body_verified } = body;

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

  if (review_note !== undefined && typeof review_note !== "string") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "review_note must be a string",
        },
      },
      { status: 400 },
    );
  }

  const note = review_note?.trim() ?? "";
  if (action === "reject" && !note) {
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

  if (
    sports_body_verified !== undefined &&
    typeof sports_body_verified !== "boolean"
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "sports_body_verified must be a boolean",
        },
      },
      { status: 400 },
    );
  }

  const { data, error } = await supabaseAdmin.rpc(
    "review_organization_application",
    {
      p_org_id: id,
      p_reviewer_id: user.id,
      p_action: action,
      p_review_note: note,
      p_sports_body_verified:
        action === "approve" && sports_body_verified === true,
    },
  );

  if (error) {
    if (error.code === "P0002") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Application not found" } },
        { status: 404 },
      );
    }
    // A rejected application goes back to review only when the applicant
    // amends and resubmits it (#582).
    if (error.message?.includes("APPLICATION_NOT_PENDING")) {
      return NextResponse.json(
        {
          error: {
            code: "APPLICATION_NOT_PENDING",
            message:
              "This application has already been reviewed. A rejected one comes back when the applicant amends and resubmits it.",
          },
        },
        { status: 409 },
      );
    }
    // Only an approved organization holds its name (#582), so another one with
    // this name may have been approved since this application was submitted.
    if (error.message?.includes("NAME_TAKEN")) {
      return NextResponse.json(
        {
          error: {
            code: "NAME_TAKEN",
            message:
              "An approved organization already uses this name. Reject this application so the applicant can amend the name.",
          },
        },
        { status: 409 },
      );
    }
    if (error.message?.includes("REGISTRATION_NUMBER_TAKEN")) {
      return NextResponse.json(
        {
          error: {
            code: "REGISTRATION_NUMBER_TAKEN",
            message: `"${error.details}" is already approved with this registration number. Reject this application, and say why in the note.`,
          },
        },
        { status: 409 },
      );
    }
    if (error.message?.includes("APPLICANT_GONE")) {
      return NextResponse.json(
        {
          error: {
            code: "APPLICANT_GONE",
            message:
              "The applicant's account no longer exists, so there is no one to make owner. Reject the application instead.",
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/admin/applications/[id]: error",
      error,
    );
  }

  // Both run after the response, one after the other: the review email first,
  // then the bank account registration, so a verification email from a
  // synchronous gateway answer can't overtake the approval it follows.
  const alreadyReviewed =
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    data.already_reviewed === true;
  if (alreadyReviewed) {
    return NextResponse.json({ data }, { status: 200 });
  }

  await inOrderAfterResponse(async () => {
    // Best-effort and never throws.
    afterResponse(() => notifyApplicationReviewed(id));

    // The approval has committed. Only now is the payout account registered with
    // the gateway — never at application time, so a pending applicant's details
    // don't reach the PSP and a rejected one doesn't cost a verification.
    // After the response, so a slow gateway doesn't hold up the admin (#555). It
    // never throws: a failure is logged with the bank account id and leaves the
    // account 'pending', and the daily payout run registers it
    // (registerPendingBankAccounts).
    if (action === "approve") {
      afterResponse(() => registerActiveOrganizationBankAccount(id));
    }
  });

  return NextResponse.json({ data }, { status: 200 });
}

export const PATCH = withAuditContext("admin.application.review", handlePatch);
