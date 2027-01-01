import { describe, expect, it } from "vitest";
import type { GatewayTransfer } from "@/services/gateway/payouts";
import { transferFeeCents } from "../transfers";

const transfer = (over: Partial<GatewayTransfer> = {}): GatewayTransfer => ({
  gatewayPayoutId: null,
  amountCents: 5000,
  feeCents: 100,
  createdAt: Date.parse("2026-12-30T01:00:05Z"),
  ...over,
});

const payout = {
  gatewayPayoutId: 88231,
  amountCents: 5000,
  sentAt: "2026-12-30T01:00:00Z",
  processedAt: "2026-12-30T01:05:00Z",
};

describe("transferFeeCents", () => {
  it("is the fee of the transfer listed for that payout", () => {
    expect(
      transferFeeCents(payout, [
        transfer({ gatewayPayoutId: 88230, feeCents: 200 }),
        transfer({
          gatewayPayoutId: 88231,
          feeCents: 150,
          createdAt: Date.parse("2026-12-25T01:00:00Z"),
        }),
        transfer({ feeCents: 300 }),
      ]),
    ).toBe(150);
  });

  it("never takes the fee of another payout, even at the same amount and time", () => {
    const other = transfer({ gatewayPayoutId: 88230 });
    expect(transferFeeCents(payout, [other])).toBeNull();
    expect(
      transferFeeCents({ ...payout, gatewayPayoutId: null }, [other]),
    ).toBeNull();
  });

  it("goes by amount and time when the transfer names no payout", () => {
    expect(transferFeeCents(payout, [transfer()])).toBe(100);
    expect(transferFeeCents(payout, [transfer({ feeCents: 0 })])).toBe(0);
  });

  it.each([
    ["another amount", { amountCents: 5100 }],
    ["one from another day", { createdAt: Date.parse("2026-12-25T01:00:00Z") }],
  ])("ignores %s", (_label, over) => {
    expect(transferFeeCents(payout, [transfer(over)])).toBeNull();
  });

  it("accepts several transfers of the same amount only when their fees agree", () => {
    expect(transferFeeCents(payout, [transfer(), transfer()])).toBe(100);
    expect(
      transferFeeCents(payout, [transfer(), transfer({ feeCents: 150 })]),
    ).toBeNull();
  });
});
