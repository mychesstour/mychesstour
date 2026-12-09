import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { authorizeOrgPermission } from "@/app/api/v1/organizations/_lib/authorize-org";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withRequestLocale } from "@/i18n/api-locale";

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorizeOrgPermission(orgId, "tournament.edit");
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc(
    "tournaments_awaiting_winners",
    { p_organization_id: orgId },
  );
  if (error) {
    return internalErrorResponse(
      `Organization ${orgId} winners due: failed to load`,
      error,
    );
  }

  return NextResponse.json({
    data: (data ?? []).map((t) => ({
      tournament_id: t.tournament_id,
      name: t.name,
      end_date: t.end_date,
      platform_prizes: t.distribution === "platform",
    })),
  });
}

export const GET = withRequestLocale(handleGet);
