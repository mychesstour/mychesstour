export interface CommissionTerms {
  rate: number;
  minCents: number;
  fixed: boolean;
  next: { rate: number; minCents: number; effectiveAt: string } | null;
}

export function currentTerms(
  current: { rate: number; min_cents: number } | null,
  pending: { rate: number; min_cents: number; effective_at: string } | null,
): CommissionTerms | null {
  if (!current) return null;
  return {
    rate: current.rate,
    minCents: current.min_cents,
    fixed: false,
    next: pending
      ? {
          rate: pending.rate,
          minCents: pending.min_cents,
          effectiveAt: pending.effective_at,
        }
      : null,
  };
}

export function fixedTerms(
  rate: number | string,
  minCents: number,
): CommissionTerms {
  return { rate: Number(rate), minCents, fixed: true, next: null };
}
