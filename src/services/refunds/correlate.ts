import { supabaseAdmin } from "@/services/supabase/admin";

interface CheckoutRefund {
  id: number;
  chip_refund_id: string | null;
  processed_at: string | null;
  last_fired_at: string | null;
  created_at: string;
  refunds: { payment: { gross_amount_cents: number } }[];
}

function totalOf(refund: CheckoutRefund): number {
  return refund.refunds.reduce(
    (sum, r) => sum + r.payment.gross_amount_cents,
    0,
  );
}

function byLatestFire(a: CheckoutRefund, b: CheckoutRefund): number {
  if (a.last_fired_at !== b.last_fired_at) {
    if (!a.last_fired_at) return 1;
    if (!b.last_fired_at) return -1;
    return a.last_fired_at > b.last_fired_at ? -1 : 1;
  }
  return a.created_at < b.created_at ? -1 : 1;
}

export async function findRefundForPurchase(
  purchaseId: string,
  chipRefundId: string | null,
  amountCents: number | null,
): Promise<{ checkoutRefundId: number | null } | { error: unknown }> {
  const { data, error } = await supabaseAdmin
    .from("checkout_refunds")
    .select(
      "id, chip_refund_id, processed_at, last_fired_at, created_at, checkout_attempt:checkout_attempts!checkout_attempt_id!inner(chip_purchase_id), refunds!checkout_refund_id(payment:payments!refunds_payment_id_registration_id_fkey(gross_amount_cents))",
    )
    .eq("checkout_attempt.chip_purchase_id", purchaseId);
  if (error) return { error };
  const all: CheckoutRefund[] = data ?? [];

  if (chipRefundId) {
    const known = all.find((r) => r.chip_refund_id === chipRefundId);
    if (known) return { checkoutRefundId: known.id };
  }

  const open = all
    .filter(
      (r) =>
        !r.processed_at && (amountCents === null || totalOf(r) === amountCents),
    )
    .sort(byLatestFire);
  if (open.length > 0) return { checkoutRefundId: open[0].id };

  const only = all.length === 1 ? all[0] : null;
  const sameRefund =
    only?.processed_at &&
    (!chipRefundId || !only.chip_refund_id) &&
    (amountCents === null || totalOf(only) === amountCents);
  return { checkoutRefundId: only && sameRefund ? only.id : null };
}
