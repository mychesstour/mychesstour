import { supabaseAdmin } from "@/services/supabase/admin";

interface CheckoutRefund {
  id: number;
  gateway_refund_id: string | null;
  processed_at: string | null;
  last_fired_at: string | null;
  created_at: string;
  refunds: { amount_cents: number }[];
}

function totalOf(refund: CheckoutRefund): number {
  return refund.refunds.reduce((sum, r) => sum + r.amount_cents, 0);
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
  gatewayRefundId: string | null,
  amountCents: number | null,
): Promise<{ checkoutRefundId: number | null } | { error: unknown }> {
  const { data, error } = await supabaseAdmin
    .from("checkout_refunds")
    .select(
      "id, gateway_refund_id, processed_at, last_fired_at, created_at, checkout_attempt:checkout_attempts!checkout_attempt_id!inner(gateway_transaction_id), refunds!checkout_refund_id(amount_cents)",
    )
    .eq("checkout_attempt.gateway_transaction_id", purchaseId);
  if (error) return { error };
  const all: CheckoutRefund[] = data ?? [];

  if (gatewayRefundId) {
    const known = all.find((r) => r.gateway_refund_id === gatewayRefundId);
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
    (!gatewayRefundId || !only.gateway_refund_id) &&
    (amountCents === null || totalOf(only) === amountCents);
  return { checkoutRefundId: only && sameRefund ? only.id : null };
}
