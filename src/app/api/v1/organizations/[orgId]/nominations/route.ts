import { createClient } from "@/services/supabase/server";
import { authorizeOrgPermission } from "@/app/api/v1/organizations/_lib/authorize-org";
import { beneficiaryStage } from "@/app/api/v1/organizations/_lib/beneficiary-lock";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withRequestLocale } from "@/i18n/api-locale";

/**
 * Payout nominations waiting on this organization. Gated on payout.beneficiary.respond, the
 * permission needed to act on one, so the dashboard panel only appears for people
 * who can use it.
 *
 * Only nominations that can still be answered are listed. The RPC marks which
 * are pending (not cancelled, accepted or paid); this leaves out the ones that have started,
 * which the accept and decline routes refuse. The date stages aren't in SQL
 * (see src/lib/tournaments/edit-policy.ts), so that filter is here.
 */
async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorizeOrgPermission(orgId, "payout.beneficiary.respond");
  if (!auth.ok) return auth.response;

  const supabase = await createClient();
  const { data, error } = await supabase
    .rpc("list_payout_nominations", { p_org_id: orgId })
    .eq("pending", true)
    .order("start_date");

  if (error) {
    return internalErrorResponse(
      `Organization ${orgId} nominations: failed to load`,
      error,
    );
  }

  const open = (data ?? [])
    .filter((n) => beneficiaryStage(n).editable)
    .map(({ tournament_id, tournament_name, start_date, organizing_organization }) => ({
      tournament_id,
      tournament_name,
      start_date,
      organizing_organization,
    }));

  return NextResponse.json({ data: open }, { status: 200 });
}

export const GET = withRequestLocale(handleGet);
