import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import {
  hasOrgPermission,
  getAuthClaims,
} from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { ORGANIZER_AGREEMENT_VERSION } from "@/lib/reference/legal";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { AGREEMENT_ACCEPTANCES_EMBED } from "@/services/organizations/agreement";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Records this organization's acceptance of the current Organizer Agreement.
 *
 * Bumping ORGANIZER_AGREEMENT_VERSION is how a new document is published: every
 * organization whose stored version is older is then behind the re-acceptance
 * gate, and the payout functions refuse to move money until it matches. This
 * route is the only way out of that state.
 *
 * The version written is the server's constant. The request body carries a
 * declaration of acceptance and nothing else — a client-supplied version would
 * let an organization claim to have accepted a document it was never shown.
 */
async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  if (!UUID_RE.test(orgId)) {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidOrgId") },
      },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidRequestBody"),
        },
      },
      { status: 400 },
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    (body as Record<string, unknown>).agreement_accepted !== true
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("acceptOrganizerAgreement"),
        },
      },
      { status: 400 },
    );
  }

  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const supabase = await createClient();
  const [
    { data: org, error: orgError },
    { count: memberCount, error: memberError },
  ] = await Promise.all([
    supabaseAdmin
      .from("organizations")
      .select(`id, ${AGREEMENT_ACCEPTANCES_EMBED}`)
      .eq("id", orgId)
      .is("deleted_at", null)
      .single(),
    supabase
      .from("organization_staff")
      .select("*", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("user_id", claims.id),
  ]);

  if (orgError) {
    if (orgError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("orgNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/agreement: orgError",
      orgError,
    );
  }

  if (memberError) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/agreement: memberError",
      memberError,
    );
  }

  if (!memberCount) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: errorText("accessDenied") } },
      { status: 403 },
    );
  }

  // Deliberately no approved_at check, unlike the other org routes: a
  // pending or rejected organization must still be able to accept a new version
  // of the agreement, otherwise a version bump would strand it permanently.
  const allowed = await hasOrgPermission(orgId, "org.agreement.accept");
  if (!allowed) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("insufficientPermissions"),
        },
      },
      { status: 403 },
    );
  }

  // Already on the current version — accepting again would only move the
  // timestamp, and the timestamp is evidence of when this version was accepted.
  const current = org.agreements.find(
    (row) => row.version === ORGANIZER_AGREEMENT_VERSION,
  );
  if (current) {
    return NextResponse.json(
      {
        data: {
          agreement_version: current.version,
          agreement_accepted_at: current.accepted_at,
        },
      },
      { status: 200 },
    );
  }

  const { data: accepted, error: insertError } = await supabaseAdmin
    .from("organizer_agreement_acceptances")
    .insert({
      organization_id: orgId,
      version: ORGANIZER_AGREEMENT_VERSION,
      accepted_by: claims.id,
    })
    .select("version, accepted_at")
    .single();

  if (insertError) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/agreement: insertError",
      insertError,
    );
  }

  return NextResponse.json(
    {
      data: {
        agreement_version: accepted.version,
        agreement_accepted_at: accepted.accepted_at,
      },
    },
    { status: 200 },
  );
}

export const POST = withRequestLocale(
  withAuditContext("org.agreement.accept", handlePost),
);
