import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";
import {
  SANDBOX_REFUND_PAYMENT_ID,
  SANDBOX_REFUNDED_PURCHASE_ID,
  sandboxRefundPayment,
} from "@/test/chip-refund";
import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { revalidateTag } from "next/cache";

const { mockFrom, mockRpc } = vi.hoisted(() => {
  function makeBuilder(getResult: () => unknown) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "neq", "in", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) => Promise.resolve(getResult()).then(onfulfilled, onrejected);
    return b;
  }

  const mockFrom = vi.fn((table: string) => {
    if (table === "tournaments")
      return makeBuilder(() => ({ data: { slug: "kl-open" }, error: null }));
    return makeBuilder(() => ({ data: null, error: null }));
  });

  const mockRpc = vi.fn<() => Promise<{ data: unknown; error: unknown }>>(() =>
    Promise.resolve({ data: null, error: null }),
  );
  return { mockFrom, mockRpc };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

const { mockFindAttempt, mockSettleAttempt, mockFindRefund } = vi.hoisted(() => ({
  mockFindAttempt: vi.fn(),
  mockSettleAttempt: vi.fn(),
  mockFindRefund: vi.fn(),
}));
vi.mock("@/services/checkout/settle", () => ({
  findCheckoutAttempt: mockFindAttempt,
  settleCheckoutAttempt: mockSettleAttempt,
}));
vi.mock("@/services/refunds/correlate", () => ({
  findRefundForPurchase: mockFindRefund,
}));

const { mockRecordOutOfBand } = vi.hoisted(() => ({ mockRecordOutOfBand: vi.fn() }));
vi.mock("@/services/refunds/out-of-band", () => ({
  recordOutOfBandRefund: mockRecordOutOfBand,
}));

const { mockRecordChargeback, mockRecordReversal } = vi.hoisted(() => ({
  mockRecordChargeback: vi.fn(),
  mockRecordReversal: vi.fn(),
}));
vi.mock("@/services/chargebacks/chargebacks", () => ({
  recordChargeback: mockRecordChargeback,
  recordChargebackReversal: mockRecordReversal,
}));

const { mockNotifyConfirmed } = vi.hoisted(() => ({ mockNotifyConfirmed: vi.fn() }));
vi.mock("@/services/registrations/notify", () => ({
  notifyRegistrationsConfirmed: mockNotifyConfirmed,
}));

const { mockNotifyRefund } = vi.hoisted(() => ({ mockNotifyRefund: vi.fn() }));
vi.mock("@/services/refunds/notify", () => ({
  notifyRefundSettlement: mockNotifyRefund,
}));

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

import { POST } from "../route";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function sign(body: string): string {
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(body);
  signer.end();
  return signer.sign(privateKey, "base64");
}

function makeRequest(payload: unknown, signature?: string) {
  const body = JSON.stringify(payload);
  return new NextRequest("http://localhost/api/v1/webhooks/chip", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-signature": signature ?? sign(body),
    },
    body,
  });
}

const ATTEMPT = {
  id: "attempt-1",
  tournament_id: "t-1",
  payer_user_id: "u-1",
  status: "pending",
  total_gross_cents: 5500,
  gateway_transaction_id: "chip-1",
  checkout_url: "https://gate.test/p/1",
  created_at: "2026-12-06T00:00:00Z",
};

function settled(overrides: Record<string, unknown> = {}) {
  return {
    result: {
      checkout_attempt_id: "attempt-1",
      registration_ids: ["reg-1", "reg-2"],
      already_processed: false,
      amount_mismatch: false,
      newly_confirmed: [],
      ...overrides,
    },
  };
}

beforeEach(() => {
  vi.stubEnv("CHIP_WEBHOOK_PUBLIC_KEY", publicKey);
  mockFindAttempt.mockResolvedValue({ attempt: ATTEMPT });
  mockSettleAttempt.mockResolvedValue(settled());
  mockFindRefund.mockResolvedValue({ checkoutRefundId: 1 });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/v1/webhooks/chip", () => {
  it("rejects an invalid signature with 401", async () => {
    const res = await POST(makeRequest({ id: "chip-1", status: "paid" }, "not-a-valid-signature"));

    expect(res.status).toBe(401);
    expect(mockSettleAttempt).not.toHaveBeenCalled();
  });

  it("settles the checkout attempt and forwards the charged amount, payment method and fee", async () => {
    const res = await POST(
      makeRequest({
        id: "chip-1",
        reference: "attempt-1",
        status: "paid",
        event_type: "purchase.paid",
        purchase: { total: 5500 },
        transaction_data: { payment_method: "fpx_b2c" },
        payment: { amount: 5500, fee_amount: 100 },
      }),
    );

    expect(res.status).toBe(200);
    expect(mockFindAttempt).toHaveBeenCalledWith("chip-1", "attempt-1");
    expect(mockSettleAttempt).toHaveBeenCalledWith({
      attemptId: "attempt-1",
      paid: true,
      amountCents: 5500,
      paymentMethod: "fpx_b2c",
      gatewayFeeCents: 100,
    });
    expect(revalidateTag).toHaveBeenCalledWith("tournament:kl-open", expect.anything());
  });

  it("verifies when the key is wrapped in quotes and uses literal \\n", async () => {
    vi.stubEnv("CHIP_WEBHOOK_PUBLIC_KEY", `"${publicKey.trim().replace(/\n/g, "\\n")}"`);

    const res = await POST(makeRequest({ id: "chip-1", status: "paid", event_type: "purchase.paid" }));

    expect(res.status).toBe(200);
    expect(mockSettleAttempt).toHaveBeenCalled();
  });

  it("401s when no public key is configured", async () => {
    vi.stubEnv("CHIP_WEBHOOK_PUBLIC_KEY", "");

    const res = await POST(makeRequest({ id: "chip-1", status: "paid", event_type: "purchase.paid" }));

    expect(res.status).toBe(401);
    expect(mockSettleAttempt).not.toHaveBeenCalled();
  });

  it("settles a failed purchase as not paid", async () => {
    await POST(makeRequest({ id: "chip-1", status: "error", event_type: "purchase.payment_failure" }));

    expect(mockSettleAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: "attempt-1", paid: false }),
    );
  });

  it("acks an intermediate (pending) event without settling", async () => {
    const res = await POST(makeRequest({ id: "chip-1", status: "created", event_type: "" }));

    expect(res.status).toBe(200);
    expect(mockFindAttempt).not.toHaveBeenCalled();
  });

  it("acks when no checkout attempt matches", async () => {
    mockFindAttempt.mockResolvedValue({ attempt: null });

    const res = await POST(
      makeRequest({ id: "chip-x", reference: "x", status: "error", event_type: "purchase.payment_failure" }),
    );

    expect(res.status).toBe(200);
    expect(mockSettleAttempt).not.toHaveBeenCalled();
  });

  it("returns 500 when the attempt lookup fails, so CHIP retries", async () => {
    mockFindAttempt.mockResolvedValue({ error: { message: "db down" } });

    const res = await POST(makeRequest({ id: "chip-1", status: "paid", event_type: "purchase.paid" }));

    expect(res.status).toBe(500);
  });

  it("returns 500 when the settle fails, so CHIP retries", async () => {
    mockSettleAttempt.mockResolvedValue({ error: { message: "db down" } });

    const res = await POST(makeRequest({ id: "chip-1", status: "paid", event_type: "purchase.paid" }));

    expect(res.status).toBe(500);
  });

  it("settles a refund on the refund row matched to the original purchase", async () => {
    const res = await POST(
      makeRequest({
        id: "refund-pay-1",
        status: "refunded",
        event_type: "payment.refunded",
        related_to: { type: "purchase", id: "chip-orig-1" },
        payment: { amount: 2100 },
        transaction_data: { payment_method: "fpx_b2c" },
      }),
    );

    expect(res.status).toBe(200);
    expect(mockFindRefund).toHaveBeenCalledWith("chip-orig-1", "refund-pay-1", 2100);
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_checkout_refund_id: 1,
      p_gateway_refund_id: "refund-pay-1",
      p_paid: true,
      p_gateway_fee_cents: null,
    });
    expect(mockSettleAttempt).not.toHaveBeenCalled();
  });

  it("settles from the refund Payment CHIP really sends (#495)", async () => {
    const res = await POST(makeRequest({ ...sandboxRefundPayment(), event_type: "payment.refunded" }));

    expect(res.status).toBe(200);
    expect(mockFindRefund).toHaveBeenCalledWith(SANDBOX_REFUNDED_PURCHASE_ID, SANDBOX_REFUND_PAYMENT_ID, 100);
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_checkout_refund_id: 1,
      p_gateway_refund_id: SANDBOX_REFUND_PAYMENT_ID,
      p_paid: true,
      p_gateway_fee_cents: 100,
    });
  });

  it.each([
    ["a bare id", "chip-orig-1"],
    ["a URL", "https://gate.chip-in.asia/api/v1/purchases/chip-orig-1/"],
    ["an object that isn't a purchase", { type: "payment", id: "chip-orig-1" }],
    ["an object with no id", { type: "purchase" }],
  ])("logs related_to given as %s and doesn't guess at it, nor use the refund's own id", async (_shape, relatedTo) => {
    const res = await POST(
      makeRequest({
        id: "refund-pay-1",
        status: "success",
        event_type: "payment.refunded",
        related_to: relatedTo,
      }),
    );

    expect(res.status).toBe(200);
    expect(console.warn).toHaveBeenCalledWith("CHIP webhook: unrecognised related_to on a refund or chargeback event", {
      relatedTo,
    });
    expect(mockFindRefund).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("acks a pending_refund without settling", async () => {
    const res = await POST(
      makeRequest({ id: "chip-orig-1", status: "pending_refund", event_type: "purchase.pending_refund" }),
    );

    expect(res.status).toBe(200);
    expect(mockFindRefund).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("settles a refund failure with p_paid=false and no refund id", async () => {
    await POST(makeRequest({ id: "chip-orig-1", status: "error", event_type: "purchase.refund_failure" }));

    expect(mockFindRefund).toHaveBeenCalledWith("chip-orig-1", null, null);
    expect(mockRpc).toHaveBeenCalledWith("settle_refund", {
      p_checkout_refund_id: 1,
      p_gateway_refund_id: null,
      p_paid: false,
      p_gateway_fee_cents: null,
    });
  });

  it("doesn't match a refund failure on the purchase's own payment amount", async () => {
    await POST(
      makeRequest({
        id: "chip-orig-1",
        type: "purchase",
        status: "error",
        event_type: "purchase.refund_failure",
        payment: { amount: 5500 },
      }),
    );

    expect(mockFindRefund).toHaveBeenCalledWith("chip-orig-1", null, null);
  });

  describe("a refund made in the CHIP dashboard (#498)", () => {
    const refunded = {
      id: "refund-pay-1",
      status: "refunded",
      event_type: "payment.refunded",
      related_to: { type: "purchase", id: "chip-orig-1" },
      payment: { amount: 5500 },
      transaction_data: { payment_method: "fpx_b2c" },
    };

    beforeEach(() => {
      mockFindRefund.mockResolvedValue({ checkoutRefundId: null });
      mockRecordOutOfBand.mockResolvedValue({
        recorded: true,
        tournament_id: "t-1",
        refund_ids: ["rf-9"],
        registration_ids: ["reg-1"],
        amount_cents: 5500,
      });
    });

    it("records it against the purchase's registrations, never through settle_refund", async () => {
      const res = await POST(makeRequest(refunded));

      expect(res.status).toBe(200);
      expect(mockRecordOutOfBand).toHaveBeenCalledWith("chip-orig-1", "refund-pay-1", 5500, null);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("acks when it can't be attributed, leaving it to the admins it alerted", async () => {
      mockRecordOutOfBand.mockResolvedValue({ recorded: false, reason: "unmatched", tournament_id: "t-1" });
      expect((await POST(makeRequest(refunded))).status).toBe(200);
    });

    it("returns 500 when it can't be recorded, so CHIP redelivers", async () => {
      mockRecordOutOfBand.mockResolvedValue({ error: new Error("db down") });
      expect((await POST(makeRequest(refunded))).status).toBe(500);
    });

    it("only acks a refund failure with no matching refund row", async () => {
      const res = await POST(
        makeRequest({ id: "chip-orig-1", status: "refund_failure", event_type: "purchase.refund_failure" }),
      );
      expect(res.status).toBe(200);
      expect(mockRecordOutOfBand).not.toHaveBeenCalled();
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  it("returns 500 when the refund correlation lookup errors", async () => {
    mockFindRefund.mockResolvedValue({ error: { message: "db down" } });

    const res = await POST(
      makeRequest({
        id: "refund-pay-1",
        status: "refunded",
        event_type: "payment.refunded",
        related_to: { type: "purchase", id: "chip-orig-1" },
      }),
    );

    expect(res.status).toBe(500);
  });
});

describe("registration confirmation email", () => {
  const paidEvent = {
    id: "chip-1",
    reference: "attempt-1",
    status: "paid",
    event_type: "purchase.paid",
    purchase: { total: 5500 },
  };

  it("emails every player this settle confirmed", async () => {
    mockSettleAttempt.mockResolvedValue(settled({ newly_confirmed: ["reg-1", "reg-2"] }));

    const res = await POST(makeRequest(paidEvent));

    expect(res.status).toBe(200);
    await runAfterCallbacks();
    expect(mockNotifyConfirmed.mock.calls).toEqual([[["reg-1", "reg-2"]]]);
  });

  it("does not email again when a retried webhook confirms nothing new", async () => {
    mockSettleAttempt.mockResolvedValue(settled({ already_processed: true }));

    await POST(makeRequest(paidEvent));

    await runAfterCallbacks();
    expect(mockNotifyConfirmed).not.toHaveBeenCalled();
  });

  it("does not email on an amount mismatch", async () => {
    mockSettleAttempt.mockResolvedValue(settled({ amount_mismatch: true, newly_confirmed: ["reg-1"] }));

    await POST(makeRequest(paidEvent));

    await runAfterCallbacks();
    expect(mockNotifyConfirmed).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("does not email on a failed purchase", async () => {
    await POST(makeRequest({ ...paidEvent, status: "error", event_type: "purchase.payment_failure" }));

    await runAfterCallbacks();
    expect(mockNotifyConfirmed).not.toHaveBeenCalled();
  });
});

describe("refund outcome email", () => {
  const refundedEvent = {
    id: "refund-pay-1",
    status: "refunded",
    event_type: "payment.refunded",
    related_to: { type: "purchase", id: "chip-orig-1" },
  };

  it("hands settle_refund's result to the notifier, which decides whether to send", async () => {
    const result = { checkout_refund_id: 1, newly_settled: true, newly_failed: false };
    mockRpc.mockResolvedValueOnce({ data: result, error: null });

    const res = await POST(makeRequest(refundedEvent));

    expect(res.status).toBe(200);
    await runAfterCallbacks();
    expect(mockNotifyRefund).toHaveBeenCalledWith(1, result);
  });

  it("hands over a refund failure too", async () => {
    const result = { checkout_refund_id: 1, newly_settled: false, newly_failed: true };
    mockRpc.mockResolvedValueOnce({ data: result, error: null });

    await POST(makeRequest({ id: "chip-orig-1", status: "error", event_type: "purchase.refund_failure" }));

    await runAfterCallbacks();
    expect(mockNotifyRefund).toHaveBeenCalledWith(1, result);
  });

  it("does not notify when settle_refund errors (CHIP will redeliver)", async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "db down" } });

    const res = await POST(makeRequest(refundedEvent));

    expect(res.status).toBe(500);
    await runAfterCallbacks();
    expect(mockNotifyRefund).not.toHaveBeenCalled();
  });

  it("does not notify on a pending_refund", async () => {
    await POST(
      makeRequest({ id: "chip-orig-1", status: "pending_refund", event_type: "purchase.pending_refund" }),
    );

    await runAfterCallbacks();
    expect(mockNotifyRefund).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/webhooks/chip — chargebacks (#916)", () => {
  const chargedBack = {
    id: "cb-pay-1",
    status: "charged_back",
    event_type: "payment.charged_back",
    related_to: { type: "purchase", id: "chip-orig-1" },
    payment: { amount: 10000 },
    transaction_data: { payment_method: "visa" },
  };
  const reversed = {
    ...chargedBack,
    status: "paid",
    event_type: "payment.chargeback_reversed",
  };

  beforeEach(() => {
    mockRecordChargeback.mockResolvedValue({
      recorded: true,
      chargeback_id: 1,
      tournament_id: "t-1",
      booked_cents: 10000,
      organizer_loss_cents: 9200,
      registration_ids: ["reg-1"],
      shortfall_cents: 0,
    });
    mockRecordReversal.mockResolvedValue({
      recorded: true,
      chargeback_id: 1,
      tournament_id: "t-1",
      restored_cents: 10000,
    });
  });

  it("records a chargeback against the original purchase, never as a settlement", async () => {
    const res = await POST(makeRequest(chargedBack));

    expect(res.status).toBe(200);
    expect(mockRecordChargeback).toHaveBeenCalledWith("cb-pay-1", "chip-orig-1", 10000, "visa");
    expect(mockSettleAttempt).not.toHaveBeenCalled();
    expect(mockFindRefund).not.toHaveBeenCalled();
  });

  it("records a reversal", async () => {
    const res = await POST(makeRequest(reversed));

    expect(res.status).toBe(200);
    expect(mockRecordReversal).toHaveBeenCalledWith("cb-pay-1", "chip-orig-1");
    expect(mockRecordChargeback).not.toHaveBeenCalled();
  });

  it("acks a redelivery or an unknown purchase", async () => {
    mockRecordChargeback.mockResolvedValue({ recorded: false, reason: "already_recorded" });
    expect((await POST(makeRequest(chargedBack))).status).toBe(200);
    mockRecordChargeback.mockResolvedValue({ recorded: false, reason: "unknown_purchase" });
    expect((await POST(makeRequest(chargedBack))).status).toBe(200);
    expect(console.error).toHaveBeenCalledWith("CHIP webhook: charged_back not recorded", {
      chipPaymentId: "cb-pay-1",
      purchaseId: "chip-orig-1",
      reason: "unknown_purchase",
    });
  });

  it("returns 500 when it can't be recorded, so CHIP redelivers", async () => {
    mockRecordChargeback.mockResolvedValue({ error: new Error("db down") });
    expect((await POST(makeRequest(chargedBack))).status).toBe(500);
    mockRecordReversal.mockResolvedValue({ error: new Error("db down") });
    expect((await POST(makeRequest(reversed))).status).toBe(500);
  });

  it.each([
    ["no related purchase", { related_to: null }],
    ["no amount", { payment: null }],
    ["no payment id", { id: undefined }],
  ])("logs and acks a chargeback with %s, recording nothing", async (_label, overrides) => {
    const res = await POST(makeRequest({ ...chargedBack, ...overrides }));

    expect(res.status).toBe(200);
    expect(mockRecordChargeback).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "CHIP webhook: chargeback event that can't be recorded",
      expect.objectContaining({ event: "payment.charged_back" }),
    );
  });
});
