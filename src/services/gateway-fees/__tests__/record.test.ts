import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockAccounts } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockAccounts: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

vi.mock("@/services/chip/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/send")>()),
  getChipSendAccounts: mockAccounts,
}));

import {
  recordGatewayFee,
  recordVerificationFee,
  verificationPriceCents,
} from "../record";

const account = (over: object = {}) => ({
  results: [
    {
      currency: "MYR",
      account_verification_fee: 1,
      account_verification_fee_type: "flat",
      ...over,
    },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockResolvedValue({ data: "booked", error: null });
  mockAccounts.mockResolvedValue(account());
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("recordGatewayFee", () => {
  it.each([
    [{ checkoutAttemptId: "a" }, { p_checkout_attempt_id: "a" }],
    [{ checkoutRefundId: 3 }, { p_checkout_refund_id: 3 }],
    [{ payoutId: "p" }, { p_payout_id: "p" }],
    [
      { bankAccountId: "b", gatewayBankAccountId: 84 },
      { p_organization_bank_account_id: "b", p_gateway_bank_account_id: 84 },
    ],
  ])("books the fee of %j against that source only", async (source, params) => {
    await expect(recordGatewayFee(source, 100)).resolves.toBe("booked");
    expect(mockRpc).toHaveBeenCalledWith("record_gateway_fee", {
      ...params,
      p_fee_cents: 100,
      p_final: false,
    });
  });

  it("reports a database error without throwing", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(recordGatewayFee({ payoutId: "p" }, 100)).resolves.toBe(
      "error",
    );
  });
});

describe("verificationPriceCents", () => {
  it("is the price CHIP lists, 0 included", async () => {
    await expect(verificationPriceCents()).resolves.toBe(100);
    mockAccounts.mockResolvedValue(account({ account_verification_fee: 0 }));
    await expect(verificationPriceCents()).resolves.toBe(0);
  });

  it("is unknown when the price isn't a flat one, or there is no MYR account", async () => {
    mockAccounts.mockResolvedValue(
      account({ account_verification_fee_type: "percentage" }),
    );
    await expect(verificationPriceCents()).resolves.toBeNull();
    mockAccounts.mockResolvedValue({ results: [] });
    await expect(verificationPriceCents()).resolves.toBeNull();
  });
});

describe("recordVerificationFee", () => {
  it("books the listed price, final even when it is 0", async () => {
    await recordVerificationFee("b", 84);
    expect(mockRpc).toHaveBeenCalledWith("record_gateway_fee", {
      p_organization_bank_account_id: "b",
      p_gateway_bank_account_id: 84,
      p_fee_cents: 100,
      p_final: true,
    });
  });

  it("leaves the fee pending when the price can't be read", async () => {
    mockAccounts.mockRejectedValue(new Error("CHIP is down"));
    await expect(recordVerificationFee("b", 84)).resolves.toBeUndefined();
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
