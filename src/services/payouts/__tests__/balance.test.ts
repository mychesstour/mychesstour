import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, results, mockAccounts, mockSendAlert, mockAdmins } =
  vi.hoisted(() => {
    const results: Record<string, { data: unknown; error: unknown }> = {};
    const mockFrom = vi.fn((table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "maybeSingle"])
        b[m] = vi.fn(() => b);
      b.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve(results[table] ?? { data: [], error: null }).then(ok);
      return b;
    });
    return {
      mockFrom,
      results,
      mockAccounts: vi.fn(),
      mockSendAlert: vi.fn(),
      mockAdmins: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/chip/send", () => ({
  getChipSendAccounts: mockAccounts,
}));
vi.mock("@/services/email/email", () => ({
  sendAdminPayoutAlertEmail: mockSendAlert,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockAdmins,
}));

import {
  alertBudgetRequested,
  alertVerificationRefusedForBalance,
  checkChipSendBalance,
} from "../balance";

function account(overrides: Record<string, unknown> = {}) {
  return {
    results: [
      {
        currency: "MYR",
        current_balance: 120,
        account_verification_fee: 1,
        account_verification_fee_type: "flat",
        ...overrides,
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(results)) delete results[k];
  mockAccounts.mockResolvedValue(account());
  mockAdmins.mockResolvedValue(
    new Map([["a-1", { email: "ops@mct.test", name: "Ops", locale: "en" }]]),
  );
  mockSendAlert.mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("checkChipSendBalance", () => {
  it("needs twenty verifications plus what is waiting to go out, fees included", async () => {
    results.payouts = {
      data: [{ amount_cents: 5000 }, { amount_cents: 2500 }],
      error: null,
    };

    const stats = await checkChipSendBalance();

    expect(stats).toEqual({
      balance_cents: 12000,
      threshold_cents: 2000 + 7500 + 200,
      low: false,
    });
    expect(mockSendAlert).not.toHaveBeenCalled();
    const payouts = mockFrom.mock.results[0].value as Record<
      string,
      ReturnType<typeof vi.fn>
    >;
    expect(payouts.eq).not.toHaveBeenCalledWith("approval", expect.anything());
    expect(payouts.eq).toHaveBeenCalledWith("status", "pending");
    expect(payouts.is).toHaveBeenCalledWith("processed_at", null);
  });

  it("alerts the admins when the balance is below that", async () => {
    mockAccounts.mockResolvedValue(account({ current_balance: 5 }));
    results.payouts = { data: [{ amount_cents: 5000 }], error: null };

    const stats = await checkChipSendBalance();

    expect(stats).toEqual({
      balance_cents: 500,
      threshold_cents: 7100,
      low: true,
    });
    expect(mockSendAlert).toHaveBeenCalledWith("ops@mct.test", {
      alert: "send_balance_low",
      recipientName: "Ops",
      amountCents: 500,
      detail:
        "Needed: RM 71.00, for the next 20 bank account verifications (RM 20.00) and 1 payout(s) waiting to go out (RM 51.00, fees included).",
      path: "/admin/payouts",
    });
  });

  it("assumes RM 1 a verification when CHIP charges a percentage", async () => {
    mockAccounts.mockResolvedValue(
      account({
        account_verification_fee: 50,
        account_verification_fee_type: "percentage",
      }),
    );

    expect((await checkChipSendBalance()).threshold_cents).toBe(2000);
  });

  it("fails the pass when there is no MYR account or the waiting list can't load", async () => {
    mockAccounts.mockResolvedValue({ results: [] });
    await expect(checkChipSendBalance()).rejects.toThrow(
      "no MYR CHIP Send account",
    );

    mockAccounts.mockResolvedValue(account());
    results.payouts = { data: null, error: { message: "db down" } };
    await expect(checkChipSendBalance()).rejects.toThrow(
      "failed to load waiting payouts: db down",
    );
  });

  it("never fails the pass over an alert that couldn't be sent", async () => {
    mockAccounts.mockResolvedValue(account({ current_balance: 0 }));
    mockAdmins.mockRejectedValue(new Error("db down"));

    await expect(checkChipSendBalance()).resolves.toMatchObject({ low: true });
    expect(console.error).toHaveBeenCalledWith(
      "Failed to alert admins (send_balance_low)",
      "db down",
    );
  });
});

describe("alertVerificationRefusedForBalance", () => {
  it("names the organization and the bank account", async () => {
    results.organization_bank_accounts = {
      data: { organization: { name: "KL Chess Club" } },
      error: null,
    };

    await alertVerificationRefusedForBalance("bank-1");

    expect(mockSendAlert).toHaveBeenCalledWith("ops@mct.test", {
      alert: "send_balance_empty",
      recipientName: "Ops",
      organizationName: "KL Chess Club",
      detail: "Bank account bank-1.",
      path: "/admin/payouts",
    });
  });
});

describe("alertBudgetRequested", () => {
  const request = {
    payouts: 3,
    totalCents: 90300,
    balanceCents: 5000,
    requestCents: 85300,
    capped: false,
  };

  it("says how much was requested, for how many payouts, and the cut-off", async () => {
    await alertBudgetRequested(request);
    expect(mockSendAlert).toHaveBeenCalledWith("ops@mct.test", {
      alert: "awaiting_budget",
      recipientName: "Ops",
      amountCents: 85300,
      detail:
        "3 payout(s) are waiting: RM 903.00 with fees. The CHIP Send balance is RM 50.00. CHIP has emailed the approvers, who must approve it before its 12:00 PM (MYT) cut-off.",
      path: "/admin/payouts",
    });
  });

  it("says when CHIP can only move part of it", async () => {
    await alertBudgetRequested({ ...request, requestCents: 40000, capped: true });
    expect(mockSendAlert).toHaveBeenCalledWith(
      "ops@mct.test",
      expect.objectContaining({
        amountCents: 40000,
        detail: expect.stringContaining("the rest is requested on a later run"),
      }),
    );
  });
});
