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
  kind: "automatic" | "early";
  status: PayoutStatus;
  approval: "pending" | "approved" | "rejected";
  amount_cents: number;
  failure_reason: string | null;
  failure_detail: string | null;
  receipt_url: string | null;
  awaiting_budget: boolean;
  can_resend: boolean;
  requested_at: string;
  processed_at: string | null;
  tournament: { id: string; name: string } | null;
  organizer: { id: string; name: string } | null;
  recipient: { id: string; name: string } | null;
  is_beneficiary: boolean;
  bank: { name: string; account_last4: string; status: string } | null;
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
  const [payoutsRes, candidatesRes] = await Promise.all([
    supabaseAdmin
      .from("payouts")
      .select(
        `id, kind, status, approval, amount_cents, settled_amount_cents, failure_reason,
         chip_receipt_url, chip_send_instruction_id, chip_send_limit_id, requested_at, processed_at,
         organization_id, recipient_organization_id,
         tournament:tournaments(id, name),
         organizer:organizations!organization_id(id, name),
         recipient:organizations!recipient_organization_id(id, name),
         bank:organization_bank_accounts!bank_account_id(bank_name, account_number, status)`,
      )
      .order("requested_at", { ascending: false })
      .limit(QUEUE_SIZE),
    supabaseAdmin.rpc("list_admin_payout_candidates"),
  ]);

  const error = payoutsRes.error ?? candidatesRes.error;
  if (error) return { data: null, error: error.message };

  const payouts = ((payoutsRes.data ?? [])).map(
    (p): AdminPayout => {
      const bank = p.bank;
      return {
        id: p.id,
        kind: p.kind,
        status: p.status,
        approval: p.approval,
        amount_cents: p.settled_amount_cents ?? p.amount_cents,
        failure_reason:
          p.status === "failed" ? describePayoutFailure(p.failure_reason) : null,
        failure_detail: p.status === "failed" ? p.failure_reason : null,
        receipt_url: p.chip_receipt_url,
        awaiting_budget: p.status === "pending" && p.chip_send_limit_id !== null,
        can_resend: canResend(p),
        requested_at: p.requested_at,
        processed_at: p.processed_at,
        tournament: p.tournament,
        organizer: p.organizer,
        recipient: p.recipient,
        is_beneficiary: p.recipient_organization_id !== p.organization_id,
        bank: bank
          ? {
              name: bank.bank_name,
              account_last4: bank.account_number.slice(-4),
              status: bank.status,
            }
          : null,
      };
    },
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
