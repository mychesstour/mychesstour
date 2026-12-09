import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const {
  mockRpc,
  mockFrom,
  mockRefundChipPurchase,
  mockGetChipPurchase,
  mockSendReturned,
  mockNotifyAdmins,
  fromResults,
} = vi.hoisted(() => {
  const fromResults: Record<string, unknown> = {};
  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of [
      "select",
      "eq",
      "in",
      "order",
      "is",
      "maybeSingle",
      "single",
    ]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(fromResults[table] ?? { data: null, error: null }).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }
  return {
    mockRpc: vi.fn(),
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRefundChipPurchase: vi.fn(),
    mockGetChipPurchase: vi.fn(),
    mockSendReturned: vi.fn(),
    mockNotifyAdmins: vi.fn(),
    fromResults,
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));

vi.mock("@/services/chip/chip", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/chip/chip")>();
  return {
    ...actual,
    refundChipPurchase: mockRefundChipPurchase,
    getChipPurchase: mockGetChipPurchase,
  };
});

vi.mock("@/services/email/email", () => ({
  sendPrizeReturnedEmail: mockSendReturned,
}));

vi.mock("../notify", () => ({
  notifyAdminsOfPrizes: mockNotifyAdmins,
}));

import {
  findPrizeReturnForPurchase,
  firePrizeReturn,
  notifyPrizeReturnSettlement,
  queuePrizePoolReturn,
  queuePrizePoolReturns,
  sweepUnfiredPrizeReturns,
} from "../returns";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";

type RpcResult = { data?: unknown; error?: unknown };
let rpcResults: Record<string, RpcResult>;

const CLAIM = {
  claimed: true,
  chip_purchase_id: "fund-purchase-1",
  amount_cents: 3000,
  purchase_total_cents: 10000,
  already_refunded_cents: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(fromResults)) delete fromResults[k];
  rpcResults = {
    claim_prize_return_fire: { data: CLAIM, error: null },
    settle_prize_return: {
      data: { newly_settled: true, newly_failed: false },
      error: null,
    },
  };
  mockRpc.mockImplementation((name: string) =>
    Promise.resolve(rpcResults[name] ?? { data: null, error: null }),
  );
  mockRefundChipPurchase.mockResolvedValue({
    type: "payment",
    id: "refund-pay-1",
    status: "success",
  });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("queuePrizePoolReturn", () => {
  it("queues through the RPC and reports the shares", async () => {
    rpcResults.queue_prize_pool_return = {
      data: {
        reason: "tournament_cancelled",
        queued: [
          { return_id: "r1", amount_cents: 3000 },
          { return_id: "r2", amount_cents: 2000 },
        ],
        total_cents: 5000,
      },
      error: null,
    };

    await expect(queuePrizePoolReturn("t-1")).resolves.toEqual({
      tournamentId: "t-1",
      reason: "tournament_cancelled",
      queued: 2,
      totalCents: 5000,
    });
    expect(mockRpc).toHaveBeenCalledWith("queue_prize_pool_return", {
      p_tournament_id: "t-1",
    });
  });

  it("hands back the database error", async () => {
    rpcResults.queue_prize_pool_return = {
      data: null,
      error: { code: "P0002", message: "nope" },
    };
    await expect(queuePrizePoolReturn("t-1")).resolves.toEqual({
      error: { code: "P0002", message: "nope" },
    });
  });
});

describe("queuePrizePoolReturns", () => {
  it("queues every candidate and counts what it queued, skipping failures", async () => {
    rpcResults.list_prize_pool_return_candidates = {
      data: ["t-1", "t-2", "t-3"],
      error: null,
    };
    mockRpc.mockImplementation(
      (name: string, args?: { p_tournament_id?: string }) => {
        if (name === "queue_prize_pool_return") {
          if (args?.p_tournament_id === "t-2") {
            return Promise.resolve({ data: null, error: { message: "boom" } });
          }
          if (args?.p_tournament_id === "t-3") {
            return Promise.resolve({
              data: { reason: "not_awarded", queued: [], total_cents: 0 },
              error: null,
            });
          }
          return Promise.resolve({
            data: {
              reason: "not_awarded",
              queued: [{ return_id: "r1", amount_cents: 700 }],
              total_cents: 700,
            },
            error: null,
          });
        }
        return Promise.resolve(rpcResults[name] ?? { data: null, error: null });
      },
    );

    await expect(queuePrizePoolReturns()).resolves.toEqual({
      tournaments: 1,
      queued: 1,
      totalCents: 700,
      failed: 1,
    });
  });

  it("throws when the candidates can't be listed, so the pass reports null", async () => {
    rpcResults.list_prize_pool_return_candidates = {
      data: null,
      error: { message: "down" },
    };
    await expect(queuePrizePoolReturns()).rejects.toThrow(
      "failed to list prize pools to return",
    );
  });
});

describe("firePrizeReturn", () => {
  it("claims with the stuck threshold, refunds the share and settles it", async () => {
    await expect(firePrizeReturn("r1")).resolves.toBe("returned");

    expect(mockRpc).toHaveBeenCalledWith("claim_prize_return_fire", {
      p_return_id: "r1",
      p_min_age: REFUND_STUCK_AFTER_INTERVAL,
    });
    expect(mockRefundChipPurchase).toHaveBeenCalledWith("fund-purchase-1", {
      amount: 3000,
    });
    expect(mockRpc).toHaveBeenCalledWith("settle_prize_return", {
      p_return_id: "r1",
      p_chip_refund_id: "refund-pay-1",
      p_paid: true,
      p_payment_method: null,
    });
  });

  it("refunds the whole purchase when the share is all of it", async () => {
    rpcResults.claim_prize_return_fire = {
      data: { ...CLAIM, amount_cents: 10000 },
      error: null,
    };
    await firePrizeReturn("r1");
    expect(mockRefundChipPurchase).toHaveBeenCalledWith("fund-purchase-1");
  });

  it("returns the claim's refusal without calling CHIP", async () => {
    rpcResults.claim_prize_return_fire = {
      data: { claimed: false, reason: "in_flight" },
      error: null,
    };
    await expect(firePrizeReturn("r1")).resolves.toBe("in_flight");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
  });

  it("leaves the return pending when CHIP is still processing", async () => {
    mockRefundChipPurchase.mockResolvedValue({
      type: "purchase",
      id: "fund-purchase-1",
      status: "pending_refund",
    });
    await expect(firePrizeReturn("r1")).resolves.toBe("processing");
    expect(mockRpc).not.toHaveBeenCalledWith(
      "settle_prize_return",
      expect.anything(),
    );
  });

  it("is an error when the CHIP call throws", async () => {
    mockRefundChipPurchase.mockRejectedValue(new Error("network"));
    await expect(firePrizeReturn("r1")).resolves.toBe("error");
  });

  describe("with reconcile", () => {
    it("settles from CHIP's record when CHIP already refunded this share", async () => {
      mockGetChipPurchase.mockResolvedValue({
        id: "fund-purchase-1",
        status: "refunded",
        purchase: { total: 10000 },
        refundable_amount: 7000,
        status_history: [
          { status: "refunded", related_object: { id: "refund-pay-7" } },
        ],
        transaction_data: { payment_method: "visa" },
      });

      await expect(firePrizeReturn("r1", { reconcile: true })).resolves.toBe(
        "reconciled",
      );
      expect(mockRefundChipPurchase).not.toHaveBeenCalled();
      expect(mockRpc).toHaveBeenCalledWith("settle_prize_return", {
        p_return_id: "r1",
        p_chip_refund_id: "refund-pay-7",
        p_paid: true,
        p_payment_method: "visa",
      });
    });

    it("refunds when CHIP hasn't refunded anything yet", async () => {
      mockGetChipPurchase.mockResolvedValue({
        id: "fund-purchase-1",
        status: "paid",
        purchase: { total: 10000 },
        refundable_amount: 10000,
      });
      await expect(firePrizeReturn("r1", { reconcile: true })).resolves.toBe(
        "returned",
      );
      expect(mockRefundChipPurchase).toHaveBeenCalled();
    });

    it("leaves an unexpected refunded total for a person", async () => {
      mockGetChipPurchase.mockResolvedValue({
        id: "fund-purchase-1",
        status: "refunded",
        purchase: { total: 10000 },
        refundable_amount: 5000,
      });
      await expect(firePrizeReturn("r1", { reconcile: true })).resolves.toBe(
        "needs_attention",
      );
      expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    });

    it("doesn't refund blind when CHIP can't be read", async () => {
      mockGetChipPurchase.mockRejectedValue(new Error("down"));
      await expect(firePrizeReturn("r1", { reconcile: true })).resolves.toBe(
        "error",
      );
      expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    });
  });
});

describe("sweepUnfiredPrizeReturns", () => {
  it("fires every unfired return and tallies the outcomes", async () => {
    rpcResults.list_unfired_prize_returns = {
      data: [{ return_id: "r1" }, { return_id: "r2" }],
      error: null,
    };
    const stats = await sweepUnfiredPrizeReturns({
      deadline: Date.now() + 10_000,
    });
    expect(stats).toEqual({ fired: 2, outcomes: { returned: 2 }, more: false });
  });

  it("does nothing and asks for another call when the budget is spent", async () => {
    const stats = await sweepUnfiredPrizeReturns({ deadline: 0 });
    expect(stats).toEqual({ fired: 0, outcomes: {}, more: true });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("throws when the work list can't be loaded", async () => {
    rpcResults.list_unfired_prize_returns = {
      data: null,
      error: { message: "down" },
    };
    await expect(
      sweepUnfiredPrizeReturns({ deadline: Date.now() + 10_000 }),
    ).rejects.toThrow("couldn't load unfired returns");
  });
});

describe("findPrizeReturnForPurchase", () => {
  const RETURNS = [
    {
      id: "r-old",
      chip_refund_id: "refund-a",
      amount_cents: 1000,
      processed_at: "2026-12-01",
      last_fired_at: "2026-12-01",
      queued_at: "2026-12-01",
    },
    {
      id: "r-open-1",
      chip_refund_id: null,
      amount_cents: 2000,
      processed_at: null,
      last_fired_at: "2026-12-02",
      queued_at: "2026-12-02",
    },
    {
      id: "r-open-2",
      chip_refund_id: null,
      amount_cents: 3000,
      processed_at: null,
      last_fired_at: "2026-12-03",
      queued_at: "2026-12-03",
    },
  ];

  it("says the purchase isn't a prize funding when no funding has it", async () => {
    fromResults.prize_fundings = { data: null, error: null };
    await expect(findPrizeReturnForPurchase("p", null, null)).resolves.toEqual({
      isPrizeFunding: false,
      returnId: null,
    });
  });

  it("matches a redelivery by its CHIP refund id, then an open return by amount, then the latest fired", async () => {
    fromResults.prize_fundings = { data: { id: "f1" }, error: null };
    fromResults.prize_returns = { data: RETURNS, error: null };

    await expect(
      findPrizeReturnForPurchase("p", "refund-a", 1000),
    ).resolves.toEqual({
      isPrizeFunding: true,
      returnId: "r-old",
    });
    await expect(
      findPrizeReturnForPurchase("p", "refund-new", 2000),
    ).resolves.toEqual({
      isPrizeFunding: true,
      returnId: "r-open-1",
    });
    await expect(findPrizeReturnForPurchase("p", null, null)).resolves.toEqual({
      isPrizeFunding: true,
      returnId: "r-open-2",
    });
  });

  it("hands back a lookup error", async () => {
    fromResults.prize_fundings = { data: null, error: { message: "down" } };
    await expect(findPrizeReturnForPurchase("p", null, null)).resolves.toEqual({
      error: { message: "down" },
    });
  });
});

describe("notifyPrizeReturnSettlement", () => {
  const ROW = {
    amount_cents: 3000,
    reason: "tournament_cancelled",
    tournament_id: "t-1",
    manual_reference: null,
    funding: {
      funder_name: "Acme",
      funder_email: "acme@sponsor.test",
      payment_method: "fpx_b2c",
    },
    payment: { payment_method: "visa" },
    tournament: {
      name: "KL Open",
      organization: { name: "KL Club", creator: { locale: "ms" } },
    },
  };

  it("sends nothing when this call settled or failed nothing", async () => {
    await notifyPrizeReturnSettlement("r1", {
      newly_settled: false,
      newly_failed: false,
    });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("emails the funder in the organizer's language once the return settles", async () => {
    fromResults.prize_returns = { data: ROW, error: null };
    await notifyPrizeReturnSettlement("r1", { newly_settled: true });

    expect(mockSendReturned).toHaveBeenCalledWith(
      "acme@sponsor.test",
      expect.objectContaining({
        funderName: "Acme",
        organizerName: "KL Club",
        tournamentName: "KL Open",
        amountCents: 3000,
        reason: "tournament_cancelled",
        paymentMethod: expect.any(String),
      }),
      "ms",
    );
  });

  it("says nothing about a payment method for a return recorded by hand", async () => {
    fromResults.prize_returns = {
      data: { ...ROW, manual_reference: "TRF-1" },
      error: null,
    };
    await notifyPrizeReturnSettlement("r1", { newly_settled: true });
    expect(mockSendReturned).toHaveBeenCalledWith(
      "acme@sponsor.test",
      expect.objectContaining({ paymentMethod: null }),
      "ms",
    );
  });

  it("alerts the admins, not the funder, on the first failure", async () => {
    fromResults.prize_returns = { data: ROW, error: null };
    await notifyPrizeReturnSettlement("r1", { newly_failed: true });
    expect(mockNotifyAdmins).toHaveBeenCalledWith(
      "t-1",
      "prize_return_failed",
      3000,
      expect.stringContaining("Acme"),
    );
    expect(mockSendReturned).not.toHaveBeenCalled();
  });

  it("is sent after the response when settled through settlePrizeReturn", async () => {
    fromResults.prize_returns = { data: ROW, error: null };
    await firePrizeReturn("r1");
    expect(mockSendReturned).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockSendReturned).toHaveBeenCalledTimes(1);
  });
});
