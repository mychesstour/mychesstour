import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockAccount } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockAccount: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

vi.mock("@/services/gateway/payouts", () => ({
  getPayoutAccount: mockAccount,
}));

import {
  recordGatewayFee,
  recordVerificationFee,
  verificationPriceCents,
} from "../record";

const account = (verificationFeeCents: number | null = 100) => ({
  balanceCents: 0,
  movableCents: 0,
  verificationFeeCents,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockResolvedValue({ data: "booked", error: null });
  mockAccount.mockResolvedValue(account());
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
  it("is the listed price, 0 included", async () => {
    await expect(verificationPriceCents()).resolves.toBe(100);
    mockAccount.mockResolvedValue(account(0));
    await expect(verificationPriceCents()).resolves.toBe(0);
  });

  it("is unknown when the price isn't a flat one, or there is no MYR account", async () => {
    mockAccount.mockResolvedValue(account(null));
    await expect(verificationPriceCents()).resolves.toBeNull();
    mockAccount.mockResolvedValue(null);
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
    mockAccount.mockRejectedValue(new Error("gateway down"));
    await expect(recordVerificationFee("b", 84)).resolves.toBeUndefined();
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
