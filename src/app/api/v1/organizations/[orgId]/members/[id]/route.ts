import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import {
  hasOrgPermission,
  getAuthClaims,
} from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_ROLES = ["admin"] as const;
type MemberRole = (typeof VALID_ROLES)[number];

async function resolveOrgAccess(
  orgId: string,
  userId: string,
): Promise<NextResponse | null> {
  const supabase = await createClient();
  const [
    { data: org, error: orgError },
    { count: memberCount, error: memberError },
  ] = await Promise.all([
    supabaseAdmin
      .from("organizations")
      .select("id, approved_at")
      .eq("id", orgId)
      .is("deleted_at", null)
      .single(),
    supabase
      .from("organization_staff")
      .select("*", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("user_id", userId),
  ]);

  if (orgError) {
    if (orgError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("orgNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "/api/v1/organizations/[orgId]/members/[id]: orgError",
      orgError,
    );
  }

  if (memberError) {
    return internalErrorResponse(
      "/api/v1/organizations/[orgId]/members/[id]: memberError",
      memberError,
    );
  }

  if (org.approved_at === null) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("orgNotApproved"),
        },
      },
      { status: 403 },
    );
  }

  if (!memberCount) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: errorText("accessDenied") } },
      { status: 403 },
    );
  }

  return null;
}

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  if (!UUID_RE.test(orgId)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidOrgId"),
        },
      },
      { status: 400 },
    );
  }

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidMemberId"),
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

  if (claims.id === id) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("cannotChangeOwnRole"),
        },
      },
      { status: 403 },
    );
  }

  const accessResult = await resolveOrgAccess(orgId, claims.id);
  if (accessResult instanceof NextResponse) return accessResult;

  const allowed = await hasOrgPermission(orgId, "staff.role.update");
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

  if (!body || typeof body !== "object" || Array.isArray(body)) {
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

  const b = body as Record<string, unknown>;
  if (!b.role || !VALID_ROLES.includes(b.role as MemberRole)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("roleMustBeAdmin"),
        },
      },
      { status: 400 },
    );
  }

  const role = b.role as MemberRole;

  const supabase = await createClient();
  const { data: membership, error: membershipError } = await supabase
    .from("organization_staff")
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("user_id", id)
    .single();

  if (membershipError) {
    if (membershipError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("memberNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/members/[id]: membershipError",
      membershipError,
    );
  }

  if (!membership) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("memberNotFound") } },
      { status: 404 },
    );
  }

  const { data: roleData, error: roleError } = await supabaseAdmin
    .from("roles")
    .select("id")
    .eq("name", role)
    .single();

  if (roleError || !roleData) {
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: errorText("roleNotFound") } },
      { status: 500 },
    );
  }

  const { error: updateError } = await supabaseAdmin
    .from("organization_staff")
    .update({ role_id: roleData.id })
    .eq("organization_id", orgId)
    .eq("user_id", id);

  if (updateError) {
    if (updateError.message?.startsWith("ORG_OWNER_REQUIRED")) {
      return ownerRequiredResponse();
    }
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/members/[id]: updateError",
      updateError,
    );
  }

  return NextResponse.json({ data: { user_id: id, role } }, { status: 200 });
}

function ownerRequiredResponse(): NextResponse {
  return NextResponse.json(
    { error: { code: "CONFLICT", message: errorText("ownerRequired") } },
    { status: 409 },
  );
}

async function handleDelete(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  if (!UUID_RE.test(orgId)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidOrgId"),
        },
      },
      { status: 400 },
    );
  }

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidMemberId"),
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

  if (claims.id === id) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("cannotRemoveSelf"),
        },
      },
      { status: 403 },
    );
  }

  const accessResult = await resolveOrgAccess(orgId, claims.id);
  if (accessResult instanceof NextResponse) return accessResult;

  const allowed = await hasOrgPermission(orgId, "staff.remove");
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

  const supabase = await createClient();
  const { data: membership, error: membershipError } = await supabase
    .from("organization_staff")
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("user_id", id)
    .single();

  if (membershipError) {
    if (membershipError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("memberNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "DELETE /api/v1/organizations/[orgId]/members/[id]: membershipError",
      membershipError,
    );
  }

  if (!membership) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("memberNotFound") } },
      { status: 404 },
    );
  }

  const { error: deleteError } = await supabaseAdmin
    .from("organization_staff")
    .delete()
    .eq("organization_id", orgId)
    .eq("user_id", id);

  if (deleteError) {
    if (deleteError.message?.startsWith("ORG_OWNER_REQUIRED")) {
      return ownerRequiredResponse();
    }
    return internalErrorResponse(
      "DELETE /api/v1/organizations/[orgId]/members/[id]: deleteError",
      deleteError,
    );
  }

  return new NextResponse(null, { status: 204 });
}

export const DELETE = withRequestLocale(
  withAuditContext("org.member.remove", handleDelete),
);
export const PATCH = withRequestLocale(
  withAuditContext("org.member.change-role", handlePatch),
);
