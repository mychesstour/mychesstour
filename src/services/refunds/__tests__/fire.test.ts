import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";
import {
  SANDBOX_REFUND_PAYMENT_ID,
  sandboxRefundPayment,
} from "@/test/chip-refund";

const { mockRpc, mockRefundChipPurchase, mockGetChipPurchase, mockNotify } =
  vi.hoisted(() => ({
    mockRpc: vi.fn(),
    mockRefundChipPurchase: vi.fn(),
    mockGetChipPurchase: vi.fn(),
    mockNotify: vi.fn(),
  }));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

vi.mock("@/services/chip/chip", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/chip/chip")>();
  return {
    ...actual,
    refundChipPurchase: mockRefundChipPurchase,
    getChipPurchase: mockGetChipPurchase,
  };
});

vi.mock("@/services/refunds/notify", () => ({
  notifyRefundSettlement: mockNotify,
}));

import { fireRefund } from "../fire";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";

const SETTLED = { settled: true, newly_settled: true, newly_failed: false };

type RpcResult = { data?: unknown; error?: unknown };
let claimResult: RpcResult;
let settleResult: RpcResult;

beforeEach(() => {
  vi.clearAllMocks();
  claimResult = {
    data: { claimed: true, original_chip_purchase_id: "purchase-1" },
    error: null,
  };
  settleResult = { data: SETTLED, error: null };
  mockRpc.mockImplementation((name: string) => {
    if (name === "claim_refund_fire") return Promise.resolve(claimResult);
    if (name === "settle_refund") return Promise.resolve(settleResult);
    throw new Error(`unexpected rpc ${name}`);
  });
  mockRefundChipPurchase.mockResolvedValue({ type: "payment", id: "refund-pay-1" });
  mockGetChipPurchase.mockResolvedValue({ id: "purchase-1", status: "paid" });
});

describe("fireRefund", () => {
  it("claims the refund with the stuck threshold before calling CHIP", async () => {
    await fireRefund("rf-1");

    expect(mockRpc).toHaveBeenCalledWith("claim_refund_fire", {
      p_refund_id: "rf-1",
      p_min_age: REFUND_STUCK_AFTER_INTERVAL,
    });
    expect(mockRpc.mock.invocationCallOrder[0]).toBeLessThan(
      mockRefundChipPurchase.mock.invocationCallOrder[0],
    );
  });

  it("refunds the purchase the claim hands back, settles it and notifies", async () => {
    await expect(fireRefund("rf-1")).resolves.toBe("refunded");

    expect(mockRefundChipPurchase).toHaveBeenCalledWith("purchase-1");
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_refund_id: "rf-1",
      p_chip_refund_id: "refund-pay-1",
      p_paid: true,
      p_payment_method: null,
    });
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledWith("rf-1", SETTLED);
  });

  it("settles straight away from the Payment CHIP really returns, status and all (#495)", async () => {
    mockRefundChipPurchase.mockResolvedValue(sandboxRefundPayment());

    await expect(fireRefund("rf-1")).resolves.toBe("refunded");
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_refund_id: "rf-1",
      p_chip_refund_id: SANDBOX_REFUND_PAYMENT_ID,
      p_paid: true,
      p_payment_method: null,
    });
  });

  it.each(["settled", "rejected", "in_flight", "no_purchase", "not_found"])(
    "never calls CHIP when the claim refuses (%s)",
    async (reason) => {
      claimResult = { data: { claimed: false, reason }, error: null };

      await expect(fireRefund("rf-1")).resolves.toBe(reason);
      expect(mockRefundChipPurchase).not.toHaveBeenCalled();
      expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
    },
  );

  it("never calls CHIP when the claim itself errors", async () => {
    claimResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund("rf-1")).resolves.toBe("error");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
  });

  it("leaves the refund pending when CHIP throws", async () => {
    mockRefundChipPurchase.mockRejectedValue(new Error("CHIP API error 503"));

    await expect(fireRefund("rf-1")).resolves.toBe("error");
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("records nothing when CHIP answers pending_refund", async () => {
    mockRefundChipPurchase.mockResolvedValue({ id: "purchase-1", status: "pending_refund" });

    await expect(fireRefund("rf-1")).resolves.toBe("processing");
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("reports an error and sends nothing when settle_refund fails", async () => {
    settleResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund("rf-1")).resolves.toBe("error");
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});

describe("fireRefund with reconcile (the ops re-fire)", () => {
  it("doesn't read CHIP on the first fire", async () => {
    await fireRefund("rf-1");
    expect(mockGetChipPurchase).not.toHaveBeenCalled();
  });

  it("refunds a purchase CHIP still shows as paid", async () => {
    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("refunded");

    expect(mockGetChipPurchase).toHaveBeenCalledWith("purchase-1");
    expect(mockRefundChipPurchase).toHaveBeenCalledWith("purchase-1");
  });

  it("settles from CHIP's record, without refunding again, when CHIP already refunded it", async () => {
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-1",
      status: "refunded",
      refundable_amount: 0,
      transaction_data: { payment_method: "fpx" },
      status_history: [
        { status: "paid", timestamp: 1, related_object: null },
        {
          status: "refunded",
          timestamp: 2,
          related_object: { type: "payment", id: "refund-pay-9" },
        },
      ],
    });

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("reconciled");

    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_refund_id: "rf-1",
      p_chip_refund_id: "refund-pay-9",
      p_paid: true,
      p_payment_method: "fpx",
    });
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledWith("rf-1", SETTLED);
  });

  it("settles with no refund id when CHIP's history doesn't name the refund Payment", async () => {
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-1",
      status: "refunded",
      refundable_amount: 0,
      status_history: [],
    });

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("reconciled");
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_refund",
      expect.objectContaining({ p_chip_refund_id: null, p_paid: true }),
    );
  });

  it("leaves a partly refunded purchase for a person", async () => {
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-1",
      status: "refunded",
      refundable_amount: 2500,
    });

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe(
      "needs_attention",
    );
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("doesn't refund again while CHIP is still processing the refund", async () => {
    mockGetChipPurchase.mockResolvedValue({ id: "purchase-1", status: "pending_refund" });

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("processing");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("doesn't refund blind when CHIP can't be read", async () => {
    mockGetChipPurchase.mockRejectedValue(new Error("CHIP API error 503"));

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("error");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
  });

  it("reports an error when settling from CHIP's record fails", async () => {
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-1",
      status: "refunded",
      refundable_amount: 0,
    });
    settleResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("error");
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("reads CHIP only after the claim succeeds", async () => {
    claimResult = { data: { claimed: false, reason: "in_flight" }, error: null };

    await expect(fireRefund("rf-1", { reconcile: true })).resolves.toBe("in_flight");
    expect(mockGetChipPurchase).not.toHaveBeenCalled();
  });
});

describe("fireRefund for one player's line of a shared purchase (#506)", () => {
  const LINE = {
    claimed: true,
    original_chip_purchase_id: "purchase-cart",
    refund_amount_cents: 2100,
    purchase_total_cents: 7300,
    already_refunded_cents: 0,
  };

  beforeEach(() => {
    claimResult = { data: LINE, error: null };
  });

  it("refunds only that line's amount", async () => {
    await expect(fireRefund("rf-kai")).resolves.toBe("refunded");

    expect(mockRefundChipPurchase).toHaveBeenCalledWith("purchase-cart", { amount: 2100 });
  });

  it("refunds the whole purchase when the line is all of it", async () => {
    claimResult = { data: { ...LINE, refund_amount_cents: 7300 }, error: null };

    await fireRefund("rf-solo");

    expect(mockRefundChipPurchase).toHaveBeenCalledWith("purchase-cart");
  });

  it("fires when CHIP shows only the other players' refunds", async () => {
    claimResult = { data: { ...LINE, already_refunded_cents: 3100 }, error: null };
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-cart",
      status: "refunded",
      purchase: { total: 7300 },
      refundable_amount: 4200,
    });

    await expect(fireRefund("rf-kai", { reconcile: true })).resolves.toBe("refunded");
    expect(mockRefundChipPurchase).toHaveBeenCalledWith("purchase-cart", { amount: 2100 });
  });

  it("settles from CHIP's record when this line is already refunded there", async () => {
    claimResult = { data: { ...LINE, already_refunded_cents: 3100 }, error: null };
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-cart",
      status: "refunded",
      purchase: { total: 7300 },
      refundable_amount: 2100,
      status_history: [{ status: "refunded", related_object: { id: "refund-pay-kai" } }],
    });

    await expect(fireRefund("rf-kai", { reconcile: true })).resolves.toBe("reconciled");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_refund",
      expect.objectContaining({ p_refund_id: "rf-kai", p_chip_refund_id: "refund-pay-kai" }),
    );
  });

  it("leaves it for a person when CHIP's refunded total matches neither", async () => {
    mockGetChipPurchase.mockResolvedValue({
      id: "purchase-cart",
      status: "refunded",
      purchase: { total: 7300 },
      refundable_amount: 7000,
    });

    await expect(fireRefund("rf-kai", { reconcile: true })).resolves.toBe("needs_attention");
    expect(mockRefundChipPurchase).not.toHaveBeenCalled();
  });
});
