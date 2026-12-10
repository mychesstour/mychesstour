import { supabaseAdmin } from "@/services/supabase/admin";

interface RefundCandidate {
  id: string;
  status: string;
  chip_refund_id: string | null;
  refund_amount_cents: number;
  processed_at: string | null;
  last_fired_at: string | null;
  requested_at: string;
}

function byLatestFire(a: RefundCandidate, b: RefundCandidate): number {
  if (a.last_fired_at !== b.last_fired_at) {
    if (!a.last_fired_at) return 1;
    if (!b.last_fired_at) return -1;
    return a.last_fired_at > b.last_fired_at ? -1 : 1;
  }
  return a.requested_at < b.requested_at ? -1 : 1;
}

export async function findRefundForPurchase(
  purchaseId: string,
  chipRefundId: string | null,
  amountCents: number | null,
): Promise<{ refundId: string | null } | { error: unknown }> {
  const { data: attempt, error: attemptError } = await supabaseAdmin
    .from("checkout_attempts")
    .select("id")
    .eq("chip_purchase_id", purchaseId)
    .maybeSingle();
  if (attemptError) return { error: attemptError };
  if (!attempt) return { refundId: null };

  const { data: lines, error: linesError } = await supabaseAdmin
    .from("payments")
    .select("registration_id")
    .eq("checkout_attempt_id", attempt.id);
  if (linesError) return { error: linesError };
  const registrationIds = ((lines ?? []) as { registration_id: string }[]).map(
    (l) => l.registration_id,
  );
  if (registrationIds.length === 0) return { refundId: null };

  const { data: refunds, error: refundsError } = await supabaseAdmin
    .from("refunds")
    .select(
      "id, status, chip_refund_id, refund_amount_cents, processed_at, last_fired_at, requested_at",
    )
    .in("registration_id", registrationIds)
    .neq("status", "rejected");
  if (refundsError) return { error: refundsError };
  const all = (refunds ?? []) as RefundCandidate[];

  if (chipRefundId) {
    const known = all.find((r) => r.chip_refund_id === chipRefundId);
    if (known) return { refundId: known.id };
  }

  const open = all.filter((r) => r.status === "pending" && !r.processed_at);
  const sameAmount =
    typeof amountCents === "number"
      ? open.filter((r) => r.refund_amount_cents === amountCents)
      : [];
  const candidates = (sameAmount.length > 0 ? sameAmount : open).sort(
    byLatestFire,
  );
  if (candidates.length > 0) return { refundId: candidates[0].id };

  const only = all.length === 1 ? all[0] : null;
  const anotherRefund =
    only?.processed_at &&
    chipRefundId &&
    only.chip_refund_id &&
    only.chip_refund_id !== chipRefundId;
  return { refundId: only && !anotherRefund ? only.id : null };
}
