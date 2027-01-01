import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";
import type { GatewayPurchase } from "@/services/gateway/purchases";

const { mockRpc, mockRefundPurchase, mockGetPurchase, mockNotify } =
  vi.hoisted(() => ({
    mockRpc: vi.fn(),
    mockRefundPurchase: vi.fn(),
    mockGetPurchase: vi.fn(),
    mockNotify: vi.fn(),
  }));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

vi.mock("@/services/gateway/purchases", () => ({
  refundPurchase: mockRefundPurchase,
  getPurchase: mockGetPurchase,
}));

vi.mock("@/services/refunds/notify", () => ({
  notifyRefundSettlement: mockNotify,
}));

import { fireRefund } from "../fire";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";

const SETTLED = { settled: true, newly_settled: true, newly_failed: false };

function purchase(over: Partial<GatewayPurchase> = {}): GatewayPurchase {
  return {
    outcome: "paid",
    refund: "none",
    totalCents: 7300,
    refundableCents: 7300,
    lastRefundId: null,
    paymentMethod: "fpx",
    feeCents: null,
    ...over,
  };
}

type RpcResult = { data?: unknown; error?: unknown };
let claimResult: RpcResult;
let settleResult: RpcResult;

beforeEach(() => {
  vi.clearAllMocks();
  claimResult = {
    data: { claimed: true, original_gateway_transaction_id: "purchase-1" },
    error: null,
  };
  settleResult = { data: SETTLED, error: null };
  mockRpc.mockImplementation((name: string) => {
    if (name === "claim_refund_fire") return Promise.resolve(claimResult);
    if (name === "settle_refund") return Promise.resolve(settleResult);
    throw new Error(`unexpected rpc ${name}`);
  });
  mockRefundPurchase.mockResolvedValue({
    status: "refunded",
    refundId: "refund-pay-1",
    feeCents: 100,
  });
  mockGetPurchase.mockResolvedValue(purchase());
});

describe("fireRefund", () => {
  it("claims the refund with the stuck threshold before calling the gateway", async () => {
    await fireRefund(1);

    expect(mockRpc).toHaveBeenCalledWith("claim_refund_fire", {
      p_checkout_refund_id: 1,
      p_min_age: REFUND_STUCK_AFTER_INTERVAL,
    });
    expect(mockRpc.mock.invocationCallOrder[0]).toBeLessThan(
      mockRefundPurchase.mock.invocationCallOrder[0],
    );
  });

  it("refunds the purchase the claim hands back, settles it and notifies", async () => {
    await expect(fireRefund(1)).resolves.toBe("refunded");

    expect(mockRefundPurchase).toHaveBeenCalledWith("purchase-1", undefined);
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_checkout_refund_id: 1,
      p_gateway_refund_id: "refund-pay-1",
      p_paid: true,
      p_gateway_fee_cents: 100,
    });
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledWith(1, SETTLED);
  });

  it.each(["settled", "in_flight", "charged_back", "no_purchase", "not_found"])(
    "never calls the gateway when the claim refuses (%s)",
    async (reason) => {
      claimResult = { data: { claimed: false, reason }, error: null };

      await expect(fireRefund(1)).resolves.toBe(reason);
      expect(mockRefundPurchase).not.toHaveBeenCalled();
      expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
    },
  );

  it("never calls the gateway when the claim itself errors", async () => {
    claimResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund(1)).resolves.toBe("error");
    expect(mockRefundPurchase).not.toHaveBeenCalled();
  });

  it("leaves the refund pending when the gateway throws", async () => {
    mockRefundPurchase.mockRejectedValue(new Error("gateway down"));

    await expect(fireRefund(1)).resolves.toBe("error");
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("records nothing while the gateway is processing it", async () => {
    mockRefundPurchase.mockResolvedValue({ status: "processing" });

    await expect(fireRefund(1)).resolves.toBe("processing");
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("reports an error and sends nothing when settle_refund fails", async () => {
    settleResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund(1)).resolves.toBe("error");
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});

describe("fireRefund with reconcile (the ops re-fire)", () => {
  it("doesn't read the gateway on the first fire", async () => {
    await fireRefund(1);
    expect(mockGetPurchase).not.toHaveBeenCalled();
  });

  it("refunds a purchase the gateway still shows as paid", async () => {
    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("refunded");

    expect(mockGetPurchase).toHaveBeenCalledWith("purchase-1");
    expect(mockRefundPurchase).toHaveBeenCalledWith("purchase-1", undefined);
  });

  it("settles from the gateway's record, without refunding again, when the gateway already refunded it", async () => {
    mockGetPurchase.mockResolvedValue(
      purchase({
        refund: "refunded",
        refundableCents: 0,
        lastRefundId: "refund-pay-9",
      }),
    );

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("reconciled");

    expect(mockRefundPurchase).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_checkout_refund_id: 1,
      p_gateway_refund_id: "refund-pay-9",
      p_paid: true,
      p_gateway_fee_cents: null,
    });
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledWith(1, SETTLED);
  });

  it("settles with no refund id when the gateway doesn't name the refund", async () => {
    mockGetPurchase.mockResolvedValue(
      purchase({ refund: "refunded", refundableCents: 0 }),
    );

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("reconciled");
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_refund",
      expect.objectContaining({ p_gateway_refund_id: null, p_paid: true }),
    );
  });

  it("leaves a partly refunded purchase for a person", async () => {
    mockGetPurchase.mockResolvedValue(
      purchase({ refund: "refunded", refundableCents: 2500 }),
    );

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe(
      "needs_attention",
    );
    expect(mockRefundPurchase).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("doesn't refund again while the gateway is still processing the refund", async () => {
    mockGetPurchase.mockResolvedValue(purchase({ refund: "processing" }));

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("processing");
    expect(mockRefundPurchase).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith("settle_refund", expect.anything());
  });

  it("doesn't refund blind when the gateway can't be read", async () => {
    mockGetPurchase.mockRejectedValue(new Error("gateway down"));

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("error");
    expect(mockRefundPurchase).not.toHaveBeenCalled();
  });

  it("reports an error when settling from the gateway's record fails", async () => {
    mockGetPurchase.mockResolvedValue(
      purchase({ refund: "refunded", refundableCents: 0 }),
    );
    settleResult = { data: null, error: { message: "db down" } };

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("error");
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("reads the gateway only after the claim succeeds", async () => {
    claimResult = { data: { claimed: false, reason: "in_flight" }, error: null };

    await expect(fireRefund(1, { reconcile: true })).resolves.toBe("in_flight");
    expect(mockGetPurchase).not.toHaveBeenCalled();
  });
});

describe("fireRefund for one player's line of a shared purchase (#506)", () => {
  const LINE = {
    claimed: true,
    original_gateway_transaction_id: "purchase-cart",
    refund_amount_cents: 2100,
    purchase_total_cents: 7300,
    already_refunded_cents: 0,
  };

  beforeEach(() => {
    claimResult = { data: LINE, error: null };
  });

  it("refunds only that line's amount", async () => {
    await expect(fireRefund(7)).resolves.toBe("refunded");

    expect(mockRefundPurchase).toHaveBeenCalledWith("purchase-cart", 2100);
  });

  it("refunds the whole purchase when the line is all of it", async () => {
    claimResult = { data: { ...LINE, refund_amount_cents: 7300 }, error: null };

    await fireRefund(8);

    expect(mockRefundPurchase).toHaveBeenCalledWith(
      "purchase-cart",
      undefined,
    );
  });

  it("fires when the gateway shows only the other players' refunds", async () => {
    claimResult = { data: { ...LINE, already_refunded_cents: 3100 }, error: null };
    mockGetPurchase.mockResolvedValue(
      purchase({ refund: "refunded", refundableCents: 4200 }),
    );

    await expect(fireRefund(7, { reconcile: true })).resolves.toBe("refunded");
    expect(mockRefundPurchase).toHaveBeenCalledWith("purchase-cart", 2100);
  });

  it("settles from the gateway's record when this line is already refunded there", async () => {
    claimResult = { data: { ...LINE, already_refunded_cents: 3100 }, error: null };
    mockGetPurchase.mockResolvedValue(
      purchase({
        refund: "refunded",
        refundableCents: 2100,
        lastRefundId: "refund-pay-kai",
      }),
    );

    await expect(fireRefund(7, { reconcile: true })).resolves.toBe("reconciled");
    expect(mockRefundPurchase).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_refund",
      expect.objectContaining({ p_checkout_refund_id: 7, p_gateway_refund_id: "refund-pay-kai" }),
    );
  });

  it("leaves it for a person when the gateway's refunded total matches neither", async () => {
    mockGetPurchase.mockResolvedValue(
      purchase({ refund: "refunded", refundableCents: 7000 }),
    );

    await expect(fireRefund(7, { reconcile: true })).resolves.toBe("needs_attention");
    expect(mockRefundPurchase).not.toHaveBeenCalled();
  });
});
