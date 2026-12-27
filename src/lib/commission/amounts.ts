export function commissionCents(
  amountCents: number,
  rate: number,
  minCents: number,
): number {
  if (amountCents <= 0) return 0;
  return Math.max(
    minCents,
    Math.floor((amountCents * Math.round(rate * 100)) / 10000),
  );
}

export function organizerReceivesCents(
  amountCents: number,
  rate: number,
  minCents: number,
): number {
  return amountCents - commissionCents(amountCents, rate, minCents);
}
