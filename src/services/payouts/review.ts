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
  gateway_bank_holder_name: string | null;
  name_check: HolderNameCheck;
}

interface PayoutReviewDocument {
  id: string;
  original_filename: string | null;
  url: string | null;
}

export interface PayoutReview {
  id: number;
  payout_id: string | null;
  request_status: "pending" | "approved" | "rejected";
  status: "pending" | "processing" | "paid" | "failed";
  amount_cents: number;
  request_seq: number;
  reason: string;
  review_note: string | null;
  failure_reason: string | null;
  failure_detail: string | null;
  requested_at: string;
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
    application_status: string;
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
  can_retry: boolean;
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
  gateway_bank_holder_name: string | null;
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
    gateway_bank_holder_name: bank.gateway_bank_holder_name ?? null,
    name_check: checkHolderName(
      bank.gateway_bank_holder_name,
      registeredName ?? bank.account_holder,
    ),
  };
}

const fullName = (u: RawUser) =>
  [u.first_name, u.last_name].filter(Boolean).join(" ") || "Unknown";

const BANK_COLUMNS =
  "bank_name, account_holder, account_number, status, is_active, gateway_bank_holder_name";

interface RawTransfer {
  id: string;
  status: PayoutReview["status"];
  failure_reason: string | null;
  processed_at: string | null;
  gateway_payout_id: number | null;
  superseded_by: string | null;
  created_at: string;
  bank: RawBank | null;
}

function latest(transfers: RawTransfer[]): RawTransfer | null {
  return transfers.reduce<RawTransfer | null>(
    (best, t) => (!best || t.created_at > best.created_at ? t : best),
    null,
  );
}

export async function loadPayoutReview(
  requestId: number,
): Promise<{ data: PayoutReview | null; error: string | null }> {
  const { data: row, error } = await supabaseAdmin
    .from("early_payout_requests")
    .select(
      `id, tournament_id, request_seq, amount_cents, reason, status, requested_at,
       reviewed_at, review_note,
       requester:users!early_payout_requests_requested_by_fkey(email, ...players!user_id(first_name, last_name)),
       reviewer:users!early_payout_requests_reviewed_by_fkey(...players!user_id(first_name, last_name)),
       tournament:tournaments(
         id, name, status, start_date, end_date, registration_closed_at,
         organization:organizations!organization_id(
           id, name,
           applications:organization_applications(id, status, entity_type, registration_number, registered_name),
           ${AGREEMENT_ACCEPTANCES_EMBED}
         )
       ),
       transfers:payouts!payouts_early_payout_request_id_tournament_id_fkey(
         id, status, failure_reason, processed_at, gateway_payout_id, superseded_by, created_at,
         bank:organization_bank_accounts!payouts_recipient_org_bank_acc_id_recipient_org_id_fkey(${BANK_COLUMNS})
       )`,
    )
    .eq("id", requestId)
    .maybeSingle();

  if (error) return { data: null, error: error.message };
  if (!row) return { data: null, error: null };

  const t = row.tournament;
  const organization = t?.organization ?? null;
  if (!t || !organization || !hasDates(t)) {
    return { data: null, error: "request is missing its tournament or organization" };
  }
  const tournament = {
    id: t.id,
    name: t.name,
    status: t.status,
    start_date: t.start_date,
    end_date: t.end_date,
    registration_closed_at: t.registration_closed_at,
  };
  const { agreements, applications, ...organizationRest } = organization;
  const agreement = latestAgreement(agreements);
  const application = latestApplication(applications);
  const transfers = (row.transfers ?? []) as RawTransfer[];
  const transfer =
    latest(transfers.filter((t) => t.status !== "failed")) ?? latest(transfers);

  const pending = row.status === "pending";

  const [capRes, problemRes, activeBankRes, documentsRes] = await Promise.all([
    supabaseAdmin.rpc("early_payout_cap", {
      p_tournament_id: row.tournament_id,
      p_exclude_request_id: row.id,
    }),
    pending
      ? supabaseAdmin.rpc("early_payout_problem", {
          p_tournament_id: row.tournament_id,
          p_exclude_request_id: row.id,
        })
      : Promise.resolve({ data: null, error: null }),
    pending
      ? supabaseAdmin
          .from("organization_bank_accounts")
          .select(BANK_COLUMNS)
          .eq("organization_id", organization.id)
          .eq("is_active", true)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabaseAdmin
      .from("organization_documents")
      .select("id, storage_path, original_filename")
      .eq("organization_id", organization.id)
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
    (documentsRes.data ?? []).map(async (doc) => {
      const { data: signed } = await supabaseAdmin.storage
        .from("organization-documents")
        .createSignedUrl(doc.storage_path, DOCUMENT_URL_TTL_SECONDS);
      return {
        id: doc.id,
        original_filename: doc.original_filename,
        url: signed?.signedUrl ?? null,
      };
    }),
  );

  const registeredName = application?.registered_name ?? null;
  const requester = row.requester;
  const reviewer = row.reviewer;
  const problem = problemRes.data as string | null;
  const status = transfer?.status ?? "pending";

  return {
    data: {
      id: row.id,
      payout_id: transfer?.id ?? null,
      request_status: row.status,
      status,
      amount_cents: row.amount_cents,
      request_seq: row.request_seq,
      reason: row.reason,
      review_note: row.status === "rejected" ? row.review_note : null,
      failure_reason:
        status === "failed" ? describePayoutFailure(transfer?.failure_reason ?? null) : null,
      failure_detail: status === "failed" ? (transfer?.failure_reason ?? null) : null,
      requested_at: row.requested_at,
      reviewed_at: row.reviewed_at,
      requested_by: requester
        ? { name: fullName(requester), email: requester.email ?? "" }
        : null,
      reviewed_by: reviewer ? { name: fullName(reviewer) } : null,
      tournament,
      organization: {
        ...organizationRest,
        application_status: application?.status ?? "pending",
        entity_type: application?.entity_type ?? null,
        registration_number: application?.registration_number ?? null,
        agreement_version: agreement?.version ?? null,
        agreement_accepted_at: agreement?.accepted_at ?? null,
        agreement_current: agreement?.version === ORGANIZER_AGREEMENT_VERSION,
        registered_name: registeredName,
      },
      bank_account: mask(
        pending ? (activeBankRes.data as RawBank | null) : (transfer?.bank ?? null),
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
        : pending && row.amount_cents > Number(cap.cap_cents)
          ? "The request is for more than can be paid early now."
          : null,
      can_resend: transfer !== null && canResend(transfer),
      can_retry:
        transfer !== null && transfer.status === "failed" && transfer.superseded_by === null,
    },
    error: null,
  };
}
