import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SANDBOX_REFUND_PAYMENT_ID,
  sandboxRefundPayment,
} from "@/test/chip-refund";

const { mockCreate, mockGet, mockCancel, mockRefund } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGet: vi.fn(),
  mockCancel: vi.fn(),
  mockRefund: vi.fn(),
}));

vi.mock("@/services/chip/chip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/chip")>()),
  createChipPurchase: mockCreate,
  getChipPurchase: mockGet,
  cancelChipPurchase: mockCancel,
  refundChipPurchase: mockRefund,
}));

import {
  cancelPurchase,
  createPurchase,
  getPurchase,
  refundPurchase,
  type NewPurchase,
} from "../purchases";

beforeEach(() => vi.clearAllMocks());

const order: NewPurchase = {
  reference: "attempt-1",
  items: [
    { name: "Test Open · Player: Pat", priceCents: 5000 },
    { name: "Test Open · Player: Kai", priceCents: 2000 },
  ],
  notes: "1 Jun 2027",
  timezone: "Asia/Kuala_Lumpur",
  payer: { email: "p@example.com", name: "Pat Player" },
  dueAt: "2027-01-01T00:10:00.500Z",
  successUrl: "https://example.test/success",
  failureUrl: "https://example.test/failure",
  cancelUrl: "https://example.test/register",
};

describe("createPurchase", () => {
  beforeEach(() => {
    mockCreate.mockResolvedValue({
      id: "purchase-1",
      checkout_url: "https://pay.example/1",
      status: "created",
    });
  });

  it("sends CHIP the whole order, and returns only its id and link", async () => {
    await expect(createPurchase(order)).resolves.toEqual({
      id: "purchase-1",
      checkoutUrl: "https://pay.example/1",
    });
    expect(mockCreate).toHaveBeenCalledWith({
      purchase: {
        currency: "MYR",
        due_strict: true,
        notes: "1 Jun 2027",
        timezone: "Asia/Kuala_Lumpur",
        products: [
          { name: "Test Open · Player: Pat", price: 5000, quantity: "1" },
          { name: "Test Open · Player: Kai", price: 2000, quantity: "1" },
        ],
      },
      client: { email: "p@example.com", full_name: "Pat Player" },
      reference: "attempt-1",
      success_redirect: "https://example.test/success",
      failure_redirect: "https://example.test/failure",
      cancel_redirect: "https://example.test/register",
      send_receipt: true,
      due: 1798762200,
    });
  });

  it("leaves the name for CHIP to ask when the payer has none", async () => {
    await createPurchase({
      ...order,
      payer: { email: "p@example.com", name: null },
    });
    expect(mockCreate.mock.calls[0][0].client).toEqual({
      email: "p@example.com",
    });
  });

  it("stays within CHIP's 10,000-character notes limit", async () => {
    await createPurchase({ ...order, notes: "x".repeat(20_000) });
    expect(mockCreate.mock.calls[0][0].purchase.notes).toHaveLength(10_000);
  });
});

describe("getPurchase", () => {
  it("translates a paid purchase", async () => {
    mockGet.mockResolvedValue({
      status: "paid",
      purchase: { total: 7300 },
      refundable_amount: 7300,
      transaction_data: { payment_method: "fpx" },
      payment: { fee_amount: 100 },
      status_history: [{ status: "paid", related_object: null }],
    });
    await expect(getPurchase("purchase-1")).resolves.toEqual({
      outcome: "paid",
      refund: "none",
      totalCents: 7300,
      refundableCents: 7300,
      lastRefundId: null,
      paymentMethod: "fpx",
      feeCents: 100,
    });
    expect(mockGet).toHaveBeenCalledWith("purchase-1");
  });

  it("says null for what CHIP leaves out", async () => {
    mockGet.mockResolvedValue({ status: "viewed" });
    await expect(getPurchase("purchase-1")).resolves.toEqual({
      outcome: "pending",
      refund: "none",
      totalCents: null,
      refundableCents: null,
      lastRefundId: null,
      paymentMethod: null,
      feeCents: null,
    });
  });

  it.each(["error", "cancelled"])("calls %s failed", async (status) => {
    mockGet.mockResolvedValue({ status });
    await expect(getPurchase("p")).resolves.toMatchObject({
      outcome: "failed",
    });
  });

  it("says when a refund is still processing", async () => {
    mockGet.mockResolvedValue({ status: "pending_refund" });
    await expect(getPurchase("p")).resolves.toMatchObject({
      refund: "processing",
    });
  });

  it("names the latest refund", async () => {
    mockGet.mockResolvedValue({
      status: "refunded",
      purchase: { total: 7300 },
      refundable_amount: 2100,
      status_history: [
        { status: "paid", related_object: null },
        { status: "refunded", related_object: { type: "payment", id: "r-1" } },
        { status: "refunded", related_object: { type: "payment", id: "r-2" } },
        { status: "refunded", related_object: null },
      ],
    });
    await expect(getPurchase("p")).resolves.toMatchObject({
      refund: "refunded",
      refundableCents: 2100,
      lastRefundId: "r-2",
    });
  });
});

describe("refundPurchase", () => {
  it("reads the Payment CHIP really returns as refunded, status and all (#495)", async () => {
    mockRefund.mockResolvedValue(sandboxRefundPayment());
    await expect(refundPurchase("purchase-1")).resolves.toEqual({
      status: "refunded",
      refundId: SANDBOX_REFUND_PAYMENT_ID,
      feeCents: 100,
    });
    expect(mockRefund.mock.calls).toEqual([["purchase-1"]]);
  });

  it("asks for part of a purchase", async () => {
    mockRefund.mockResolvedValue({ type: "payment", id: "r-1" });
    await refundPurchase("purchase-1", 2100);
    expect(mockRefund).toHaveBeenCalledWith("purchase-1", { amount: 2100 });
  });

  it("is processing when CHIP answers with the purchase", async () => {
    mockRefund.mockResolvedValue({
      type: "purchase",
      id: "purchase-1",
      status: "pending_refund",
    });
    await expect(refundPurchase("purchase-1")).resolves.toEqual({
      status: "processing",
    });
  });
});

describe("cancelPurchase", () => {
  it("cancels it at CHIP", async () => {
    await cancelPurchase("purchase-1");
    expect(mockCancel).toHaveBeenCalledWith("purchase-1");
  });
});
