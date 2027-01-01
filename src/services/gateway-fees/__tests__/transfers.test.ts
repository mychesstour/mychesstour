import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockList } = vi.hoisted(() => ({ mockList: vi.fn() }));

vi.mock("@/services/chip/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/send")>()),
  listChipSendLimits: mockList,
}));

import type { ChipSendLimit } from "@/services/chip/interfaces/send-limit";
import { listTransfersSince, transferFeeCents } from "../transfers";

function transfer(over: Partial<ChipSendLimit> = {}): ChipSendLimit {
  return {
    id: 1,
    currency: "MYR",
    fee_type: "flat",
    transaction_type: "out",
    amount: 50,
    fee: 1,
    net_amount: -51,
    from_settlement: "2026-12-30",
    status: "success",
    expiry_reason: null,
    approvals_required: 0,
    approvals_received: 0,
    created_at: "2026-12-30T01:00:05Z",
    updated_at: "2026-12-30T01:00:05Z",
    ...over,
  };
}

const payout = {
  instructionId: 88231,
  amountCents: 5000,
  sentAt: "2026-12-30T01:00:00Z",
  processedAt: "2026-12-30T01:05:00Z",
};

describe("transferFeeCents", () => {
  it("is the fee of the transfer CHIP lists for that send instruction", () => {
    expect(
      transferFeeCents(payout, [
        transfer({ id: 1, send_instruction_id: 88230, fee: 2 }),
        transfer({
          id: 2,
          send_instruction_id: 88231,
          fee: 1.5,
          created_at: "2026-12-25T01:00:00Z",
        }),
        transfer({ id: 3, fee: 3 }),
      ]),
    ).toBe(150);
  });

  it("never takes the fee of another instruction, even at the same amount and time", () => {
    const other = transfer({ send_instruction_id: 88230 });
    expect(transferFeeCents(payout, [other])).toBeNull();
    expect(
      transferFeeCents({ ...payout, instructionId: null }, [other]),
    ).toBeNull();
  });

  it("goes by amount and time when CHIP names no instruction", () => {
    expect(
      transferFeeCents(payout, [transfer({ send_instruction_id: null })]),
    ).toBe(100);
    expect(transferFeeCents(payout, [transfer()])).toBe(100);
    expect(transferFeeCents(payout, [transfer({ fee: 0 })])).toBe(0);
  });

  it.each([
    ["another amount", { amount: 51 }],
    ["money coming in", { transaction_type: "in" as const }],
    ["one that didn't go through", { status: "expired" as const }],
    ["one from another day", { created_at: "2026-12-25T01:00:00Z" }],
  ])("ignores %s", (_label, over) => {
    expect(transferFeeCents(payout, [transfer(over)])).toBeNull();
  });

  it("accepts several transfers of the same amount only when their fees agree", () => {
    expect(transferFeeCents(payout, [transfer(), transfer({ id: 2 })])).toBe(
      100,
    );
    expect(
      transferFeeCents(payout, [transfer(), transfer({ id: 2, fee: 1.5 })]),
    ).toBeNull();
  });
});

describe("listTransfersSince", () => {
  const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`;
  const since = Date.parse(day(20));

  function pages(...days: number[][]) {
    mockList.mockImplementation(async (page: number) => ({
      results: days[page - 1].map((d) =>
        transfer({ id: d, created_at: day(d) }),
      ),
      meta: { pagination: { total_pages: days.length } },
    }));
  }

  beforeEach(() => vi.clearAllMocks());

  it("reads newest first and stops once a page is too old", async () => {
    pages([30, 28], [26, 24], [15, 14], [10, 9]);
    const found = await listTransfersSince(since);
    expect(mockList.mock.calls).toEqual([[1], [2], [3]]);
    expect(found.map((t) => t.id)).toEqual([30, 28, 26, 24, 15, 14]);
  });

  it("starts from the last page when CHIP lists the oldest first", async () => {
    pages([9, 10], [14, 15], [24, 26], [28, 30]);
    await listTransfersSince(since);
    expect(mockList.mock.calls).toEqual([[1], [4], [3], [2]]);
  });
});
