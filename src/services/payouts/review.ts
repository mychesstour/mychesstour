import { supabaseAdmin } from "@/services/supabase/admin";
import { ORGANIZER_AGREEMENT_VERSION } from "@/lib/reference/legal";
import { describePayoutFailure } from "./failure-reason";
import { describeEarlyPayoutProblem } from "./recipient-problem";
import { canResend } from "./resend";
import { checkHolderName, type HolderNameCheck } from "./holder-name";
import { hasDates } from "@/lib/tournaments/scheduled";
import { latestApplication } from "@/services/organizations/application";
import {
  AGREEMENT_ACCEPTANCES_EMBED,
  latestAgreement,
} from "@/services/organizations/agreement";

export const DOCUMENT_URL_TTL_SECONDS = 300;

interface EarlyPayoutCap {
  net_revenue_cents: number;
  paid_payouts_cents: number;
  live_refund_cents: number;
  max_pct: number;
  ceiling_cents: number;
  early_committed_cents: number;
  available_cents: number;
  cap_cents: number;
}

interface PayoutReviewBankAccount {
  bank_name: string;
  account_holder: string;
  account_number_last4: string;
  status: "pending" | "verified" | "rejected" | "name_mismatch";
  is_active: boolean;
  bank_holder_name: string | null;
  name_check: HolderNameCheck;
}

interface PayoutReviewDocument {
  id: string;
  doc_type: string;
  original_filename: string | null;
  url: string | null;
}

export interface PayoutReview {
  id: string;
  kind: "automatic" | "early";
  approval: "pending" | "approved" | "rejected";
  status: "pending" | "processing" | "paid" | "failed";
  amount_cents: number;
  settled_amount_cents: number | null;
  request_seq: number | null;
  reason: string | null;
  rejection_reason: string | null;
  failure_reason: string | null;
  failure_detail: string | null;
  created_at: string;
  reviewed_at: string | null;
  requested_by: { name: string; email: string } | null;
  reviewed_by: { name: string } | null;
  tournament: {
    id: string;
    name: string;
    status: string;
    start_date: string;
    end_date: string;
    registration_closed_at: string | null;
  };
  organization: {
    id: string;
    name: string;
    approval_status: string;
    entity_type: string | null;
    registration_number: string | null;
    agreement_version: string | null;
    agreement_accepted_at: string | null;
    agreement_current: boolean;
    registered_name: string | null;
  };
  bank_account: PayoutReviewBankAccount | null;
  documents: PayoutReviewDocument[];
  cap: EarlyPayoutCap;
  approval_blocked: string | null;
  can_resend: boolean;
}

interface RawUser {
  first_name: string | null;
  last_name: string | null;
  email?: string | null;
}

interface RawBank {
  bank_name: string;
  account_holder: string;
  account_number: string;
  status: PayoutReviewBankAccount["status"];
  is_active: boolean;
  bank_holder_name: string | null;
}

function mask(
  bank: RawBank | null,
  registeredName: string | null,
): PayoutReviewBankAccount | null {
  if (!bank) return null;
  return {
    bank_name: bank.bank_name,
    account_holder: bank.account_holder,
    account_number_last4: bank.account_number.slice(-4),
    status: bank.status,
    is_active: bank.is_active,
    bank_holder_name: bank.bank_holder_name ?? null,
    name_check: checkHolderName(
      bank.bank_holder_name,
      registeredName ?? bank.account_holder,
    ),
  };
}

const fullName = (u: RawUser) =>
  [u.first_name, u.last_name].filter(Boolean).join(" ") || "Unknown";

const BANK_COLUMNS =
  "bank_name, account_holder, account_number, status, is_active, bank_holder_name:chip_bank_holder_name";

export async function loadPayoutReview(
  payoutId: string,
): Promise<{ data: PayoutReview | null; error: string | null }> {
  const { data: row, error } = await supabaseAdmin
    .from("payouts")
    .select(
      `id, kind, approval, status, amount_cents, settled_amount_cents, request_seq,
       reason, rejection_reason, failure_reason, created_at, reviewed_at,
       processed_at, chip_send_instruction_id, tournament_id, recipient_organization_id,
       requester:users!requested_by(email, ...players!user_id(first_name, last_name)),
       reviewer:users!reviewed_by(...players!user_id(first_name, last_name)),
       tournament:tournaments(id, name, status, start_date, end_date, registration_closed_at),
       recipient:organizations!recipient_organization_id(
         id, name,
         applications:organization_applications(id, status, entity_type, registration_number, registered_name),
         ${AGREEMENT_ACCEPTANCES_EMBED}
       ),
       bank:organization_bank_accounts!bank_account_id(${BANK_COLUMNS})`,
    )
    .eq("id", payoutId)
    .maybeSingle();

  if (error) return { data: null, error: error.message };
  if (!row) return { data: null, error: null };

  const p = row;

  const tournament = p.tournament;
  const recipient = p.recipient;
  if (!tournament || !recipient || !hasDates(tournament)) {
    return { data: null, error: "payout is missing its tournament or recipient" };
  }
  const { agreements, applications, ...recipientRest } = recipient;
  const agreement = latestAgreement(agreements);
  const application = latestApplication(applications);

  const pending = p.approval === "pending";

  const [capRes, problemRes, activeBankRes, documentsRes] = await Promise.all([
    supabaseAdmin.rpc("early_payout_cap", {
      p_tournament_id: p.tournament_id,
      p_exclude_payout_id: p.id,
    }),
    pending
      ? supabaseAdmin.rpc("early_payout_problem", {
          p_tournament_id: p.tournament_id,
          p_exclude_payout_id: p.id,
        })
      : Promise.resolve({ data: null, error: null }),
    pending
      ? supabaseAdmin
          .from("organization_bank_accounts")
          .select(BANK_COLUMNS)
          .eq("organization_id", p.recipient_organization_id)
          .eq("is_active", true)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabaseAdmin
      .from("organization_documents")
      .select("id, doc_type, storage_path, original_filename")
      .eq("organization_id", p.recipient_organization_id)
      .order("created_at", { ascending: true }),
  ]);

  const loadError =
    capRes.error ??
    problemRes.error ??
    activeBankRes.error ??
    documentsRes.error;
  if (loadError) return { data: null, error: loadError.message };

  const cap = capRes.data?.[0] ?? null;
  if (!cap) return { data: null, error: "early_payout_cap returned nothing" };

  const documents = await Promise.all(
    ((documentsRes.data ?? []) as {
      id: string;
      doc_type: string;
      storage_path: string;
      original_filename: string | null;
    }[]).map(async (doc) => {
      const { data: signed } = await supabaseAdmin.storage
        .from("organization-documents")
        .createSignedUrl(doc.storage_path, DOCUMENT_URL_TTL_SECONDS);
      return {
        id: doc.id,
        doc_type: doc.doc_type,
        original_filename: doc.original_filename,
        url: signed?.signedUrl ?? null,
      };
    }),
  );

  const registeredName = application?.registered_name ?? null;
  const requester = p.requester;
  const reviewer = p.reviewer;
  const problem = problemRes.data as string | null;

  return {
    data: {
      id: p.id,
      kind: p.kind,
      approval: p.approval,
      status: p.status,
      amount_cents: p.amount_cents,
      settled_amount_cents: p.settled_amount_cents,
      request_seq: p.request_seq,
      reason: p.reason,
      rejection_reason: p.rejection_reason,
      failure_reason: p.status === "failed" ? describePayoutFailure(p.failure_reason) : null,
      failure_detail: p.status === "failed" ? p.failure_reason : null,
      created_at: p.created_at,
      reviewed_at: p.reviewed_at,
      requested_by: requester
        ? { name: fullName(requester), email: requester.email ?? "" }
        : null,
      reviewed_by: reviewer ? { name: fullName(reviewer) } : null,
      tournament,
      organization: {
        ...recipientRest,
        approval_status: application?.status ?? "pending",
        entity_type: application?.entity_type ?? null,
        registration_number: application?.registration_number ?? null,
        agreement_version: agreement?.version ?? null,
        agreement_accepted_at: agreement?.accepted_at ?? null,
        agreement_current: agreement?.version === ORGANIZER_AGREEMENT_VERSION,
        registered_name: registeredName,
      },
      bank_account: mask(
        pending ? (activeBankRes.data as RawBank | null) : p.bank,
        registeredName,
      ),
      documents,
      cap: {
        net_revenue_cents: Number(cap.net_revenue_cents),
        paid_payouts_cents: Number(cap.paid_payouts_cents),
        live_refund_cents: Number(cap.live_refund_cents),
        max_pct: Number(cap.max_pct),
        ceiling_cents: Number(cap.ceiling_cents),
        early_committed_cents: Number(cap.early_committed_cents),
        available_cents: Number(cap.available_cents),
        cap_cents: Number(cap.cap_cents),
      },
      approval_blocked: problem
        ? describeEarlyPayoutProblem(problem)
        : pending && p.amount_cents > Number(cap.cap_cents)
          ? "The request is for more than can be paid early now."
          : null,
      can_resend: canResend(p),
    },
    error: null,
  };
}
