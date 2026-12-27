export type RefundState = "processing" | "refunded" | "failed";

export function refundState(refund: {
  processed_at: string | null;
  failed_at: string | null;
}): RefundState {
  if (refund.processed_at) return "refunded";
  if (refund.failed_at) return "failed";
  return "processing";
}

export function registrationRefund<T extends { payment_id: number }>(
  refunds: readonly T[] | null | undefined,
  currentPaymentId: number | null,
): T | null {
  return refunds?.find((r) => r.payment_id === currentPaymentId) ?? null;
}
