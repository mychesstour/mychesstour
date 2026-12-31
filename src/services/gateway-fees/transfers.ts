import type { GatewayTransfer } from "@/services/gateway/payouts";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface PaidPayout {
  gatewayPayoutId: number | null;
  amountCents: number;
  sentAt: string;
  processedAt: string;
}

export function transferFeeCents(
  payout: PaidPayout,
  transfers: GatewayTransfer[],
): number | null {
  const own = transfers.filter(
    (t) =>
      t.gatewayPayoutId !== null &&
      t.gatewayPayoutId === payout.gatewayPayoutId,
  );
  const from = Date.parse(payout.sentAt) - HOUR_MS;
  const until = Date.parse(payout.processedAt) + DAY_MS;
  const matches =
    own.length > 0
      ? own
      : transfers.filter(
          (t) =>
            t.gatewayPayoutId === null &&
            t.amountCents === payout.amountCents &&
            t.createdAt >= from &&
            t.createdAt <= until,
        );
  const fees = new Set(matches.map((t) => t.feeCents));
  return fees.size === 1 ? [...fees][0] : null;
}
