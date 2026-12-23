import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { avatarUrl } from "@/lib/storage/avatar";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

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
      .select("id, approved_at")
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
      "GET /api/v1/organizations/[orgId]/members: orgError",
      orgError,
    );
  }

  if (memberError) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/members: memberError",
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

  const { data: members, error: membersError } = await supabase
    .from("organization_staff")
    .select("user_id, joined_at, roles(name)")
    .eq("organization_id", orgId)
    .order("joined_at", { ascending: true });

  if (membersError) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/members: membersError",
      membersError,
    );
  }

  const rows = members ?? [];
  const { data: people, error: peopleError } = await supabaseAdmin
    .from("users")
    .select("id, email, ...players!user_id(first_name, last_name, avatar_path)")
    .in(
      "id",
      rows.map((m) => m.user_id),
    );

  if (peopleError) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/members: peopleError",
      peopleError,
    );
  }

  const personById = new Map(people.map((person) => [person.id, person]));

  return NextResponse.json(
    {
      data: rows.flatMap((m) => {
        const person = personById.get(m.user_id);
        if (!person) return [];
        return [
          {
            user_id: m.user_id,
            email: person.email,
            first_name: person.first_name,
            last_name: person.last_name,
            avatar_url: avatarUrl(person.avatar_path),
            role: m.roles.name,
            joined_at: m.joined_at,
          },
        ];
      }),
    },
    { status: 200 },
  );
}

export const GET = withRequestLocale(handleGet);
