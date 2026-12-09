export interface CommissionTerms {
  rate: number;
  fixed: boolean;
  next: { rate: number; effectiveAt: string } | null;
}

export function currentTerms(
  current: { rate: number } | null,
  pending: { rate: number; effective_at: string } | null,
): CommissionTerms | null {
  if (!current) return null;
  return {
    rate: current.rate,
    fixed: false,
    next: pending
      ? { rate: pending.rate, effectiveAt: pending.effective_at }
      : null,
  };
}

export function fixedTerms(rate: number | string): CommissionTerms {
  return { rate: Number(rate), fixed: true, next: null };
}
