import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { hasOrgPermission } from "@/services/supabase/permission";
import { authorizeOrgPermission } from "@/app/api/v1/organizations/_lib/authorize-org";
import { describePayoutFailure } from "@/services/payouts/failure-reason";
import {
  describeEarlyPayoutProblem,
  describeRecipientProblem,
} from "@/services/payouts/recipient-problem";
import { formatRinggit, parseSentinel } from "@/services/payouts/format";
import {
  EARLY_PAYOUT_CLOSED_NOTE,
  MIN_PAYOUT_CENTS,
} from "@/services/payouts/constants";
import { notifyAdminsOfEarlyRequest } from "@/services/payouts/notify";
import { validateEarlyPayoutRequest } from "./validators";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

// Filing a request emails the platform admins, and templates are read from disk.
export const runtime = "nodejs";

interface OverviewRow {
  tournament_id: string;
  tournament_name: string;
  tournament_status: string;
  organizing_organization_id: string | null;
  organizing_organization: string | null;
  recipient_organization_id: string | null;
  recipient_organization: string | null;
  is_beneficiary: boolean;
  net_revenue_cents: number;
  paid_payouts_cents: number;
  available_cents: number;
  early_requests_used: number;
  recipient_problem: string | null;
  early_payout_cap_cents: number;
  early_payout_problem: string | null;
}


/**
 * An organization's payout position: per-tournament figures plus history, covering
 * tournaments it organized and those it accepted as beneficiary.
 *
 * Gated on payout.view, which org admins hold. Bank details are deliberately absent:
 * where the money lands is bank_account.read, owner only.
 *
 * `early_payout` says how much could be requested early and, if nothing can, why.
 * `can_request_early_payout` is whether this viewer holds payout.request (owners).
 */
async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorizeOrgPermission(orgId, "payout.read");
  if (!auth.ok) return auth.response;

  const [overview, canRequest] = await Promise.all([
    supabaseAdmin.rpc("list_organization_payout_overview", { p_org_id: orgId }),
    hasOrgPermission(orgId, "payout.request"),
  ]);
  if (overview.error) {
    return internalErrorResponse(
      `Organization ${orgId} payouts: failed to load`,
      overview.error,
    );
  }
  const overviewRows = (overview.data ?? []) as OverviewRow[];
  const tournamentIds = overviewRows.map((row) => row.tournament_id);

  const supabase = await createClient();
  const [transfers, requests] = await Promise.all([
    supabaseAdmin
      .from("payouts")
      .select(
        "id, tournament_id, early_payout_request_id, amount_cents, status, failure_reason, gateway_receipt_url, created_at, processed_at, request:early_payout_requests!payouts_early_payout_request_id_tournament_id_fkey(reason), entries:ledger!ledger_payout_id_fkey(type, amount_cents)",
      )
      .in("tournament_id", tournamentIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("early_payout_requests")
      .select("id, tournament_id, amount_cents, status, reason, review_note, requested_at")
      .in("tournament_id", tournamentIds)
      .neq("status", "approved"),
  ]);
  const error = transfers.error ?? requests.error;
  if (error) {
    return internalErrorResponse(
      `Organization ${orgId} payouts: failed to load`,
      error,
    );
  }

  const tournaments = overviewRows.map((row) => ({
    tournament_id: row.tournament_id,
    name: row.tournament_name,
    status: row.tournament_status,
    organizer: row.organizing_organization,
    recipient: {
      organization_id: row.recipient_organization_id,
      name: row.recipient_organization,
      problem: row.recipient_problem
        ? describeRecipientProblem(row.recipient_problem)
        : null,
    },
    is_beneficiary: row.is_beneficiary,
    net_revenue_cents: row.net_revenue_cents,
    paid_payouts_cents: row.paid_payouts_cents,
    available_cents: row.available_cents,
    early_requests_used: row.early_requests_used,
    // Only the organizing org can ask; a beneficiary is paid in full at the end.
    early_payout: row.is_beneficiary
      ? null
      : {
          cap_cents: row.early_payout_cap_cents,
          blocked: row.early_payout_problem
            ? describeEarlyPayoutProblem(row.early_payout_problem)
            : null,
        },
  }));

  const settledCents = (p: {
    amount_cents: number;
    entries: { type: string; amount_cents: number }[] | null;
  }) => {
    const booked = p.entries?.find((e) => e.type === "payout");
    return booked ? -booked.amount_cents : p.amount_cents;
  };
  const names = new Map(tournaments.map((t) => [t.tournament_id, t.name]));
  const beneficiaryOf = new Set(
    overviewRows
      .filter((row) => row.organizing_organization_id !== orgId)
      .map((row) => row.tournament_id),
  );

  const sent = (transfers.data ?? []).map((p) => ({
    id: p.id,
    tournament_id: p.tournament_id,
    tournament_name: names.get(p.tournament_id) ?? null,
    kind: p.early_payout_request_id === null ? "automatic" : "early",
    amount_cents: settledCents(p),
    status: p.status,
    request_status: "approved",
    reason: p.request?.reason ?? null,
    review_note: null,
    // In words: the stored value can hold the gateway's raw response.
    failure_reason:
      p.status === "failed" ? describePayoutFailure(p.failure_reason) : null,
    gateway_receipt_url: p.gateway_receipt_url,
    created_at: p.created_at,
    processed_at: p.processed_at,
    is_beneficiary: beneficiaryOf.has(p.tournament_id),
  }));
  const isClosed = (r: { status: string; review_note: string | null }) =>
    r.status === "rejected" && r.review_note === EARLY_PAYOUT_CLOSED_NOTE;
  const unsent = (requests.data ?? []).map((r) => ({
    id: `request-${r.id}`,
    tournament_id: r.tournament_id,
    tournament_name: names.get(r.tournament_id) ?? null,
    kind: "early",
    amount_cents: r.amount_cents,
    status: "pending",
    request_status: isClosed(r) ? "closed" : r.status,
    reason: r.reason,
    review_note:
      r.status === "rejected" && !isClosed(r) ? r.review_note : null,
    failure_reason: null,
    gateway_receipt_url: null,
    created_at: r.requested_at,
    processed_at: null,
    is_beneficiary: false,
  }));
  const payouts = [...sent, ...unsent].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );

  return NextResponse.json(
    { data: { tournaments, payouts, can_request_early_payout: canRequest } },
    { status: 200 },
  );
}

const errorResponse = (code: string, message: string, status: number) =>
  NextResponse.json({ error: { code, message } }, { status });

// request_early_payout's refusals, as responses an organizer can act on.
function requestErrorResponse(error: {
  code?: string;
  message: string;
}): NextResponse | null {
  if (error.code === "P0002") {
    return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
  }
  if (error.code === "42501") {
    return errorResponse(
      "FORBIDDEN",
      errorText("earlyPayoutOwnerOnly"),
      403,
    );
  }
  // The indexes behind the function's own checks: two requests racing past them.
  if (error.code === "23505") {
    if (error.message.includes("uq_early_payout_requests_one_pending")) {
      return errorResponse(
        "PAYOUT_IN_FLIGHT",
        describeEarlyPayoutProblem("early_payout_in_flight"),
        409,
      );
    }
    if (error.message.includes("uq_early_payout_requests_seq")) {
      return errorResponse(
        "PAYOUT_LIMIT_REACHED",
        describeEarlyPayoutProblem("early_payout_limit_reached"),
        409,
      );
    }
    return null;
  }
  if (error.code !== "P0001") return null;

  const parsed = parseSentinel(error.message);
  if (!parsed) return null;
  const { sentinel, detail } = parsed;

  switch (sentinel) {
    case "EARLY_PAYOUT_NOT_ALLOWED": {
      const code = detail.trim();
      if (code === "early_payout_limit_reached") {
        return errorResponse("PAYOUT_LIMIT_REACHED", describeEarlyPayoutProblem(code), 409);
      }
      if (code === "early_payout_in_flight") {
        return errorResponse("PAYOUT_IN_FLIGHT", describeEarlyPayoutProblem(code), 409);
      }
      return errorResponse("EARLY_PAYOUT_NOT_ALLOWED", describeEarlyPayoutProblem(code), 409);
    }
    case "EARLY_PAYOUT_EXCEEDS_CAP": {
      const match = detail.match(/^(\d+) cents requested, (\d+) cents can be paid early$/);
      return errorResponse(
        "PAYOUT_EXCEEDS_CAP",
        match
          ? `${formatRinggit(Number(match[1]))} is more than the ${formatRinggit(Number(match[2]))} that can be paid out early.`
          : "That is more than can be paid out early.",
        400,
      );
    }
    case "PAYOUT_BELOW_MINIMUM":
      return errorResponse(
        "PAYOUT_BELOW_MINIMUM",
        errorText("minimumPayout", {
          amount: formatRinggit(MIN_PAYOUT_CENTS, apiLocale()),
        }),
        400,
      );
    case "EARLY_PAYOUT_INVALID":
      return errorResponse("VALIDATION_ERROR", detail, 400);
    default:
      return null;
  }
}

/**
 * Requests an early payout: up to half a tournament's net revenue, at most twice,
 * for a platform admin to approve. Registration may still be open (#663). Owner
 * only (payout.request), as it moves money to a bank account.
 *
 * The request reserves its amount straight away. Nothing is sent until it is
 * approved; see PATCH /api/v1/admin/payouts/[id].
 */
async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorizeOrgPermission(orgId, "payout.request");
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", errorText("invalidRequestBody"), 400);
  }

  const validated = validateEarlyPayoutRequest(body);
  if ("error" in validated) return validated.error;
  const { tournament_id, amount_cents, reason } = validated.data;

  // The function checks payout.request against the tournament's own organization,
  // which may not be the one in this URL.
  const supabase = await createClient();
  const { data: tournament, error: lookupError } = await supabase
    .from("tournaments")
    .select("id")
    .eq("id", tournament_id)
    .eq("organization_id", orgId)
    .maybeSingle();

  if (lookupError) {
    return internalErrorResponse(
      `Early payout: failed to look up tournament ${tournament_id}`,
      lookupError,
    );
  }
  if (!tournament) {
    return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
  }

  const { data: requestId, error } = await supabaseAdmin.rpc("request_early_payout", {
    p_tournament_id: tournament_id,
    p_user_id: auth.userId,
    p_amount_cents: amount_cents,
    p_reason: reason,
  });

  if (error) {
    const mapped = requestErrorResponse(error);
    if (mapped) {
      console.warn(
        `Early payout: request_early_payout refused tournament ${tournament_id}`,
        error.message,
      );
      return mapped;
    }
    return internalErrorResponse(
      `Early payout: request_early_payout failed for tournament ${tournament_id}`,
      error,
    );
  }

  console.info(
    `Early payout: user ${auth.userId} requested ${amount_cents} cents for tournament ${tournament_id} (request ${requestId})`,
  );

  // The admin queue would otherwise be the only way anyone finds out.
  afterResponse(() => notifyAdminsOfEarlyRequest(requestId));

  return NextResponse.json({ data: { request_id: requestId } }, { status: 201 });
}

export const POST = withRequestLocale(withAuditContext("payout.request-early", handlePost));
export const GET = withRequestLocale(handleGet);
