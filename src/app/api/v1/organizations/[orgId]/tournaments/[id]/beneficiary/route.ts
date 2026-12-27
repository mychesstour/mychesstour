import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { authorizeOrgPermission, UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import { nominationErrorResponse } from "@/app/api/v1/organizations/_lib/nomination-errors";
import {
  BENEFICIARY_LOCK_COLUMNS,
  beneficiaryLockResponse,
} from "@/app/api/v1/organizations/_lib/beneficiary-lock";
import { notifyBeneficiaryNominated } from "@/services/payouts/notify";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

// Nominating emails the nominee, and email templates are read from disk.
export const runtime = "nodejs";

/**
 * Nominates another organization to receive this tournament's payout, or withdraws
 * the nomination with `beneficiary_organization_id: null`. It redirects nothing until
 * the nominee accepts. Owner only: this decides where money goes.
 */
async function handlePut(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeOrgPermission(orgId, "payout.beneficiary.nominate");
  if (!auth.ok) return auth.response;

  // A nomination emails the nominee organization's owners.
  const limited = await enforceRateLimit(
    "payoutNomination",
    request,
    auth.userId,
  );
  if (limited) return limited;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errorText("invalidTournamentId") } },
      { status: 400 },
    );
  }

  let body: { beneficiary_organization_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errorText("invalidRequestBody") } },
      { status: 400 },
    );
  }

  const beneficiary = body.beneficiary_organization_id;
  if (beneficiary !== null && (typeof beneficiary !== "string" || !UUID_RE.test(beneficiary))) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "beneficiary_organization_id must be a valid ID or null",
        },
      },
      { status: 400 },
    );
  }

  // The RPC checks the permission against the tournament's own organization, which
  // may not be the one in this URL.
  const supabase = await createClient();
  const { data: tournament, error: lookupError } = await supabase
    .from("tournaments")
    .select(`id, ${BENEFICIARY_LOCK_COLUMNS}`)
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  if (lookupError) {
    return internalErrorResponse(
      `Payout beneficiary: failed to look up tournament ${id}`,
      lookupError,
    );
  }
  if (!tournament) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("tournamentNotFound") } },
      { status: 404 },
    );
  }

  // Locked once the tournament starts. The RPC and the beneficiary trigger
  // cover cancellation and payment, but not the dates.
  const locked = beneficiaryLockResponse(tournament);
  if (locked) return locked;

  const { data, error } = await supabaseAdmin.rpc("nominate_payout_beneficiary", {
    p_tournament_id: id,
    p_beneficiary_org_id: beneficiary,
    p_user_id: auth.userId,
  });

  if (error) {
    return nominationErrorResponse(error, `nominating a beneficiary for tournament ${id}`);
  }

  // The nominee has to accept before anything is redirected, so tell it.
  if (beneficiary) {
    afterResponse(() => notifyBeneficiaryNominated(id, beneficiary));
  }

  return NextResponse.json({ data }, { status: 200 });
}

export const PUT = withRequestLocale(withAuditContext("payout-nomination.nominate", handlePut));
