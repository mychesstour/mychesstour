export type RefundState = "processing" | "refunded" | "failed";

export function refundState(refund: {
  processed_at: string | null;
  failed_at: string | null;
}): RefundState {
  if (refund.processed_at) return "refunded";
  if (refund.failed_at) return "failed";
  return "processing";
}

export function registrationRefund<T>(
  refunds: readonly T[] | null | undefined,
): T | null {
  return refunds?.[0] ?? null;
}
