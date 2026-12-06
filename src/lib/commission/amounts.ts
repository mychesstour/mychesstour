export function commissionCents(amountCents: number, rate: number): number {
  return Math.floor((amountCents * Math.round(rate * 100)) / 10000);
}

export function organizerReceivesCents(
  amountCents: number,
  rate: number,
): number {
  return amountCents - commissionCents(amountCents, rate);
}
