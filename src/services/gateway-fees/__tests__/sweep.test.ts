import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFrom,
  queries,
  results,
  mockPurchase,
  mockTransfers,
  mockRecord,
  mockPrice,
} = vi.hoisted(() => {
  const queries: Array<Array<[string, unknown[]]>> = [];
  const results: Array<Record<string, unknown>> = [];
  return {
    queries,
    results,
    mockFrom: vi.fn(() => {
      const calls: Array<[string, unknown[]]> = [];
      queries.push(calls);
      const b: Record<string, unknown> = {};
      for (const m of ["select", "gte", "lt", "or", "order", "limit"]) {
        b[m] = vi.fn((...args: unknown[]) => {
          calls.push([m, args]);
          return b;
        });
      }
      b.then = (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) =>
        Promise.resolve(
          results.shift() ?? { data: [], count: 0, error: null },
        ).then(ok, no);
      return b;
    }),
    mockPurchase: vi.fn(),
    mockTransfers: vi.fn(),
    mockRecord: vi.fn(),
    mockPrice: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/chip/chip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/chip")>()),
  getChipPurchase: mockPurchase,
}));
vi.mock("../record", () => ({
  recordGatewayFee: mockRecord,
  verificationPriceCents: mockPrice,
}));
vi.mock("../transfers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../transfers")>()),
  listTransfersSince: mockTransfers,
}));

import { sweepMissingGatewayFees } from "../sweep";

const NOW = Date.parse("2026-12-31T02:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function row(over: object) {
  return {
    checkout_attempt_id: null,
    checkout_refund_id: null,
    payout_id: null,
    organization_bank_account_id: null,
    gateway_bank_account_id: null,
    last_answer_cents: null,
    created_at: ago(1),
    checkout_attempts: null,
    payouts: null,
    ...over,
  };
}

const payment = (id: string, over: object = {}) =>
  row({
    checkout_attempt_id: id,
    checkout_attempts: { chip_purchase_id: `purchase-${id}` },
    ...over,
  });

function given(rows: unknown[], overdue = 0) {
  results.push(
    { data: rows, error: null },
    { data: null, count: overdue, error: null },
  );
}

const sweep = (options = {}) =>
  sweepMissingGatewayFees({ now: () => NOW, ...options });

beforeEach(() => {
  vi.clearAllMocks();
  queries.length = 0;
  results.length = 0;
  mockRecord.mockResolvedValue("booked");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("sweepMissingGatewayFees", () => {
  it("asks for what settled in the last 30 days and wasn't asked about today", async () => {
    given([]);
    await sweep();
    expect(queries[0]).toEqual(
      expect.arrayContaining([
        ["gte", ["created_at", ago(30)]],
        [
          "or",
          ["last_asked_at.is.null,last_asked_at.lt.2026-12-30T06:00:00.000Z"],
        ],
      ]),
    );
  });

  it("books the fee a purchase has now", async () => {
    given([payment("a")]);
    mockPurchase.mockResolvedValue({ payment: { fee_amount: 120 } });
    await expect(sweep()).resolves.toMatchObject({
      checked: 1,
      booked: 1,
      more: false,
    });
    expect(mockPurchase).toHaveBeenCalledWith("purchase-a");
    expect(mockRecord).toHaveBeenCalledWith({ checkoutAttemptId: "a" }, 120, {
      final: false,
    });
  });

  it("believes a 0 only once the payment settled a week ago", async () => {
    given([payment("new"), payment("old", { created_at: ago(7) })]);
    mockPurchase.mockResolvedValue({ payment: { fee_amount: 0 } });
    await sweep();
    expect(mockRecord.mock.calls).toEqual([
      [{ checkoutAttemptId: "new" }, 0, { final: false }],
      [{ checkoutAttemptId: "old" }, 0, { final: true }],
    ]);
  });

  it("goes by what CHIP last said about a refund, which it can't look up", async () => {
    given([
      row({ checkout_refund_id: 1, created_at: ago(8) }),
      row({ checkout_refund_id: 2, last_answer_cents: 0, created_at: ago(8) }),
    ]);
    await sweep();
    expect(mockPurchase).not.toHaveBeenCalled();
    expect(mockRecord.mock.calls).toEqual([
      [{ checkoutRefundId: 1 }, null, { final: true }],
      [{ checkoutRefundId: 2 }, 0, { final: true }],
    ]);
  });

  it("finds payout fees in one read of CHIP's transfers", async () => {
    const payouts = {
      chip_send_instruction_id: 11,
      amount_cents: 5000,
      sent_at: ago(1),
      processed_at: ago(1),
      created_at: ago(2),
    };
    given([
      row({ payout_id: "p1", payouts }),
      row({
        payout_id: "p2",
        payouts: { ...payouts, chip_send_instruction_id: 12 },
      }),
    ]);
    mockTransfers.mockResolvedValue([
      {
        transaction_type: "out",
        status: "success",
        send_instruction_id: 11,
        amount: 50,
        fee: 1,
        created_at: ago(1),
      },
    ]);
    await sweep();
    expect(mockTransfers).toHaveBeenCalledTimes(1);
    expect(mockTransfers).toHaveBeenCalledWith(Date.parse(ago(1)) - 3_600_000);
    expect(mockRecord.mock.calls).toEqual([
      [{ payoutId: "p1" }, 100, { final: true }],
      [{ payoutId: "p2" }, null, { final: true }],
    ]);
  });

  it("books a bank account verification at the listed price", async () => {
    given([
      row({ organization_bank_account_id: "b", gateway_bank_account_id: 84 }),
    ]);
    mockPrice.mockResolvedValue(100);
    await sweep();
    expect(mockRecord).toHaveBeenCalledWith(
      { bankAccountId: "b", gatewayBankAccountId: 84 },
      100,
      { final: true },
    );
  });

  it("carries on when CHIP can't answer for one of them", async () => {
    given([payment("a"), payment("b")]);
    mockPurchase
      .mockRejectedValueOnce(new Error("CHIP API error 404"))
      .mockResolvedValueOnce({ payment: { fee_amount: 100 } });
    await expect(sweep()).resolves.toMatchObject({
      checked: 2,
      booked: 1,
      error: 1,
    });
  });

  it("asks to be called again after a full page, unless nothing got through", async () => {
    const page = Array.from({ length: 100 }, (_, i) => payment(String(i)));
    mockPurchase.mockResolvedValue({ payment: { fee_amount: 100 } });
    given(page);
    await expect(sweep()).resolves.toMatchObject({ checked: 100, more: true });

    mockPurchase.mockRejectedValue(new Error("CHIP is down"));
    given(page);
    await expect(sweep()).resolves.toMatchObject({ error: 100, more: false });
  });

  it("stops at its time budget and asks to be called again", async () => {
    given(Array.from({ length: 10 }, (_, i) => payment(String(i))));
    mockPurchase.mockResolvedValue({ payment: { fee_amount: 100 } });
    const times = [NOW, NOW, NOW + 50_000];
    await expect(
      sweepMissingGatewayFees({ now: () => times.shift() ?? NOW + 50_000 }),
    ).resolves.toMatchObject({ checked: 5, more: true });
  });

  it("reports the fees nobody could find in 30 days", async () => {
    given([], 2);
    await expect(sweep()).resolves.toMatchObject({ overdue: 2 });
    expect(console.error).toHaveBeenCalledWith(
      "Gateway fees: 2 still unknown after 30 days; see pending_gateway_fees",
    );
  });

  it("fails when the pending fees can't be loaded", async () => {
    results.push({ data: null, error: { message: "db down" } });
    await expect(sweep()).rejects.toThrow("db down");
  });
});
