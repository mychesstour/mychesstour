import { formatRate } from "./rate";
import { formatInstantDate } from "@/lib/tournaments/datetime";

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

export function describeTerms(terms: CommissionTerms): string[] {
  const rate = formatRate(terms.rate);
  if (terms.fixed) {
    return [
      `This tournament's rate was fixed at ${rate} when it was published.`,
    ];
  }
  const lines = [
    "The rate is fixed when you publish. Tournaments already published keep theirs.",
  ];
  if (terms.next) {
    const from = formatInstantDate(
      terms.next.effectiveAt,
      "Asia/Kuala_Lumpur",
      {
        withZone: false,
      },
    );
    lines.unshift(
      `${rate} now. ${formatRate(terms.next.rate)} for tournaments published from ${from}.`,
    );
  }
  return lines;
}
