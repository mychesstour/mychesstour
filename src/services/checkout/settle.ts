import { supabaseAdmin } from "@/services/supabase/admin";
import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import { countMetric } from "@/services/sentry/metrics";

export interface CheckoutSettlement {
  checkout_attempt_id: string;
  registration_ids: string[];
  already_processed: boolean;
  amount_mismatch: boolean;
  newly_confirmed: string[];
  refund_queued: string[];
  reschedule_request_id: number | null;
  reschedule_choice_opened: string[];
  duplicate_payment: boolean;
  duplicate_registration_ids: string[];
}

export interface SettleCheckoutArgs {
  attemptId: string;
  paid: boolean;
  amountCents?: number | null;
  paymentMethod?: string | null;
  gatewayFeeCents?: number | null;
}

function settlementResult(settlement: CheckoutSettlement, paid: boolean) {
  if (settlement.already_processed) return "already_processed";
  if (settlement.amount_mismatch) return "amount_mismatch";
  if (settlement.duplicate_payment) return "duplicate_payment";
  return paid ? "confirmed" : "failed";
}

export async function settleCheckoutAttempt({
  attemptId,
  paid,
  amountCents = null,
  paymentMethod = null,
  gatewayFeeCents = null,
}: SettleCheckoutArgs): Promise<
  { result: CheckoutSettlement } | { error: unknown }
> {
  const { data, error } = await supabaseAdmin.rpc("settle_checkout_attempt", {
    p_checkout_attempt_id: attemptId,
    p_paid: paid,
    p_amount_cents: amountCents,
    p_payment_method: paymentMethod,
    p_gateway_fee_cents: gatewayFeeCents,
  });
  if (error) {
    countMetric("checkout.settlement", { paid, result: "error" });
    return { error };
  }

  const raw = (data ?? {}) as Partial<CheckoutSettlement>;
  const result: CheckoutSettlement = {
    checkout_attempt_id: raw.checkout_attempt_id ?? attemptId,
    registration_ids: raw.registration_ids ?? [],
    already_processed: raw.already_processed === true,
    amount_mismatch: raw.amount_mismatch === true,
    newly_confirmed: raw.newly_confirmed ?? [],
    refund_queued: raw.refund_queued ?? [],
    reschedule_request_id: raw.reschedule_request_id ?? null,
    reschedule_choice_opened: raw.reschedule_choice_opened ?? [],
    duplicate_payment: raw.duplicate_payment === true,
    duplicate_registration_ids: raw.duplicate_registration_ids ?? [],
  };
  countMetric("checkout.settlement", {
    paid,
    result: settlementResult(result, paid),
  });
  if (result.newly_confirmed.length > 0) {
    countMetric(
      "checkout.registrations_confirmed",
      {},
      result.newly_confirmed.length,
    );
  }
  return { result };
}

export interface CheckoutAttemptRow {
  id: string;
  tournament_id: string;
  payer_user_id: string | null;
  status: "pending" | "paid" | "failed";
  total_gross_cents: number;
  gateway_transaction_id: string | null;
  checkout_url: string | null;
  created_at: string;
  due_at: string;
}

const ATTEMPT_COLUMNS =
  "id, tournament_id, payer_user_id, status, total_gross_cents, gateway_transaction_id, checkout_url, created_at, due_at";

export async function findCheckoutAttempt(
  purchaseId: string | null | undefined,
  reference: string | null | undefined,
): Promise<{ attempt: CheckoutAttemptRow | null } | { error: unknown }> {
  if (purchaseId) {
    const { data, error } = await supabaseAdmin
      .from("checkout_attempts")
      .select(ATTEMPT_COLUMNS)
      .eq("gateway_transaction_id", purchaseId)
      .maybeSingle();
    if (error) return { error };
    if (data) return { attempt: data as CheckoutAttemptRow };
  }
  if (reference && UUID_RE.test(reference)) {
    const { data, error } = await supabaseAdmin
      .from("checkout_attempts")
      .select(ATTEMPT_COLUMNS)
      .eq("id", reference)
      .maybeSingle();
    if (error) return { error };
    if (data) return { attempt: data as CheckoutAttemptRow };
  }
  return { attempt: null };
}

export async function getCheckoutAttempt(
  attemptId: string,
): Promise<CheckoutAttemptRow | null> {
  const { data } = await supabaseAdmin
    .from("checkout_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("id", attemptId)
    .maybeSingle();
  return (data as CheckoutAttemptRow | null) ?? null;
}
