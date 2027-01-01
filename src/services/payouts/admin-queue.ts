import { supabaseAdmin } from "@/services/supabase/admin";
import { describePayoutFailure } from "./failure-reason";
import { canResend } from "./resend";
import {
  describeBlockReason,
  describeRecipientProblem,
} from "./recipient-problem";

export type PayoutStatus = "pending" | "processing" | "paid" | "failed";

export interface AdminPayout {
  id: string;
  payout_id: string | null;
  request_id: number | null;
  kind: "automatic" | "early";
  status: PayoutStatus;
  request_status: "pending" | "approved" | "rejected";
  amount_cents: number;
  failure_reason: string | null;
  failure_detail: string | null;
  gateway_receipt_url: string | null;
  awaiting_budget: boolean;
  can_resend: boolean;
  can_retry: boolean;
  created_at: string;
  processed_at: string | null;
  tournament: { id: string; name: string } | null;
  organizer: { id: string; name: string } | null;
  recipient: { id: string; name: string } | null;
  is_beneficiary: boolean;
  bank: { bank_name: string; account_last4: string; status: string } | null;
}

export interface AdminPayoutCandidate {
  tournament_id: string;
  tournament_name: string;
  end_date: string;
  organizer: string | null;
  recipient: string | null;
  is_beneficiary: boolean;
  available_cents: number;
  blocked: string | null;
}

export interface AdminPayoutQueue {
  candidates: AdminPayoutCandidate[];
  payouts: AdminPayout[];
}

interface RawCandidate {
  tournament_id: string;
  tournament_name: string;
  end_date: string;
  organizing_organization: string | null;
  recipient_organization: string | null;
  is_beneficiary: boolean;
  available_cents: number;
  block_reason: string | null;
  recipient_problem: string | null;
}

const QUEUE_SIZE = 200;

export async function loadAdminPayoutQueue(): Promise<
  { data: AdminPayoutQueue; error: null } | { data: null; error: string }
> {
  const [payoutsRes, requestsRes, candidatesRes] = await Promise.all([
    supabaseAdmin
      .from("payouts")
      .select(
        `id, early_payout_request_id, superseded_by, status, amount_cents, failure_reason,
         gateway_receipt_url, gateway_payout_id, created_at, processed_at, recipient_org_id,
         budget:send_budget_requests(approved_at, expired_at),
         tournament:tournaments(id, name, organizer:organizations!organization_id(id, name)),
         recipient:organizations!payouts_recipient_org_id_fkey(id, name),
         bank:organization_bank_accounts!payouts_recipient_org_bank_acc_id_recipient_org_id_fkey(bank_name, account_number, status)`,
      )
      .order("created_at", { ascending: false })
      .limit(QUEUE_SIZE),
    supabaseAdmin
      .from("early_payout_requests")
      .select(
        "id, status, amount_cents, requested_at, tournament:tournaments(id, name, organizer:organizations!organization_id(id, name))",
      )
      .neq("status", "approved")
      .order("requested_at", { ascending: false })
      .limit(QUEUE_SIZE),
    supabaseAdmin.rpc("list_admin_payout_candidates"),
  ]);

  const error = payoutsRes.error ?? requestsRes.error ?? candidatesRes.error;
  if (error) return { data: null, error: error.message };

  const paidRequests = new Set(
    (payoutsRes.data ?? [])
      .filter((p) => p.status === "paid")
      .map((p) => p.early_payout_request_id),
  );
  const transfers = (payoutsRes.data ?? []).map((p): AdminPayout => {
    const bank = p.bank;
    const organizer = p.tournament?.organizer ?? null;
    return {
      id: p.id,
      payout_id: p.id,
      request_id: p.early_payout_request_id,
      kind: p.early_payout_request_id === null ? "automatic" : "early",
      status: p.status,
      request_status: "approved",
      amount_cents: p.amount_cents,
      failure_reason:
        p.status === "failed" ? describePayoutFailure(p.failure_reason) : null,
      failure_detail: p.status === "failed" ? p.failure_reason : null,
      gateway_receipt_url: p.gateway_receipt_url,
      awaiting_budget:
        p.status === "pending" &&
        p.budget !== null &&
        p.budget.approved_at === null &&
        p.budget.expired_at === null,
      can_resend: canResend(p),
      can_retry:
        p.early_payout_request_id !== null &&
        p.status === "failed" &&
        p.superseded_by === null &&
        !paidRequests.has(p.early_payout_request_id),
      created_at: p.created_at,
      processed_at: p.processed_at,
      tournament: p.tournament ? { id: p.tournament.id, name: p.tournament.name } : null,
      organizer,
      recipient: p.recipient,
      is_beneficiary: organizer !== null && p.recipient_org_id !== organizer.id,
      bank: bank
        ? {
            bank_name: bank.bank_name,
            account_last4: bank.account_number.slice(-4),
            status: bank.status,
          }
        : null,
    };
  });

  const unsent = (requestsRes.data ?? []).map((r): AdminPayout => {
    const organizer = r.tournament?.organizer ?? null;
    return {
      id: `request-${r.id}`,
      payout_id: null,
      request_id: r.id,
      kind: "early",
      status: "pending",
      request_status: r.status,
      amount_cents: r.amount_cents,
      failure_reason: null,
      failure_detail: null,
      gateway_receipt_url: null,
      awaiting_budget: false,
      can_resend: false,
      can_retry: false,
      created_at: r.requested_at,
      processed_at: null,
      tournament: r.tournament ? { id: r.tournament.id, name: r.tournament.name } : null,
      organizer,
      recipient: organizer,
      is_beneficiary: false,
      bank: null,
    };
  });

  const payouts = [...transfers, ...unsent].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );

  const candidates = ((candidatesRes.data ?? []) as RawCandidate[]).map(
    (c): AdminPayoutCandidate => ({
      tournament_id: c.tournament_id,
      tournament_name: c.tournament_name,
      end_date: c.end_date,
      organizer: c.organizing_organization,
      recipient: c.recipient_organization,
      is_beneficiary: c.is_beneficiary,
      available_cents: c.available_cents,
      blocked: c.block_reason
        ? describeBlockReason(c.block_reason)
        : c.recipient_problem
          ? describeRecipientProblem(c.recipient_problem)
          : null,
    }),
  );

  return { data: { candidates, payouts }, error: null };
}
