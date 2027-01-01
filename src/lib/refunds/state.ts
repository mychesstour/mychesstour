export type RefundState = "processing" | "refunded" | "failed";

export function refundState(refund: {
  processed_at: string | null;
  failed_at: string | null;
}): RefundState {
  if (refund.processed_at) return "refunded";
  if (refund.failed_at) return "failed";
  return "processing";
}

export function registrationRefunds<
  T extends { payment_id: number; created_at: string },
>(
  refunds: readonly T[] | null | undefined,
  currentPaymentId: number | null,
): T[] {
  return (refunds ?? [])
    .filter((r) => r.payment_id === currentPaymentId)
    .toSorted((a, b) => (a.created_at < b.created_at ? -1 : 1));
}

export function refundableCents(
  payment: {
    gross_amount_cents: number;
    refunds: readonly { amount_cents: number }[];
  } | null,
): number {
  if (!payment) return 0;
  return payment.refunds.reduce(
    (left, refund) => left - refund.amount_cents,
    payment.gross_amount_cents,
  );
}
