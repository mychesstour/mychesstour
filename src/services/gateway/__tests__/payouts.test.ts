import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChipSendLimit } from "@/services/chip/interfaces/send-limit";

const m = vi.hoisted(() => ({
  accounts: vi.fn(),
  register: vi.fn(),
  bankAccount: vi.fn(),
  send: vi.fn(),
  instruction: vi.fn(),
  increase: vi.fn(),
  limit: vi.fn(),
  limits: vi.fn(),
}));

vi.mock("@/services/chip/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/send")>()),
  getChipSendAccounts: m.accounts,
  registerChipBankAccount: m.register,
  getChipBankAccount: m.bankAccount,
  createChipSendInstruction: m.send,
  getChipSendInstruction: m.instruction,
  increaseChipSendLimit: m.increase,
  getChipSendLimit: m.limit,
  listChipSendLimits: m.limits,
}));

import { ChipSendError } from "@/services/chip/send";
import { GatewayError } from "../errors";
import {
  getBankAccount,
  getBudgetRequest,
  getPayout,
  getPayoutAccount,
  listTransfersSince,
  registerBankAccount,
  requestBudget,
  sendPayout,
} from "../payouts";

beforeEach(() => vi.clearAllMocks());

describe("getPayoutAccount", () => {
  const account = (over: object = {}) => ({
    results: [
      {
        currency: "MYR",
        current_balance: 120.1,
        convertible_balance_from_statement: 400,
        account_verification_fee: 1,
        account_verification_fee_type: "flat",
        ...over,
      },
    ],
  });

  it("gives the MYR account's figures in cents", async () => {
    m.accounts.mockResolvedValue(account());
    await expect(getPayoutAccount()).resolves.toEqual({
      balanceCents: 12010,
      movableCents: 40000,
      verificationFeeCents: 100,
    });
  });

  it("has no verification fee to name when CHIP charges a percentage", async () => {
    m.accounts.mockResolvedValue(
      account({ account_verification_fee_type: "percentage" }),
    );
    await expect(getPayoutAccount()).resolves.toMatchObject({
      verificationFeeCents: null,
    });
  });

  it("is null without a MYR account", async () => {
    m.accounts.mockResolvedValue({ results: [] });
    await expect(getPayoutAccount()).resolves.toBeNull();
  });
});

describe("bank accounts", () => {
  const verified = {
    id: 84,
    status: "verified",
    reference: "bank-1",
    name: "KL CHESS CLUB",
    rejection_reason: null,
  };

  it("registers one and translates the answer", async () => {
    m.register.mockResolvedValue(verified);
    await expect(
      registerBankAccount({
        reference: "bank-1",
        accountNumber: "157380112229",
        bankCode: "MBBEMYKL",
        holderName: "KL Chess Club",
      }),
    ).resolves.toEqual({
      id: 84,
      reference: "bank-1",
      outcome: "verified",
      rawStatus: "verified",
      holderName: "KL CHESS CLUB",
      rejectionReason: null,
    });
    expect(m.register).toHaveBeenCalledWith({
      account_number: "157380112229",
      bank_code: "MBBEMYKL",
      name: "KL Chess Club",
      reference: "bank-1",
    });
  });

  it("is null when CHIP no longer has it", async () => {
    m.bankAccount.mockRejectedValue(new ChipSendError(404, "Not found"));
    await expect(getBankAccount(84)).resolves.toBeNull();
  });

  it("throws when it can't be looked up", async () => {
    m.bankAccount.mockRejectedValue(new ChipSendError(503, "down"));
    await expect(getBankAccount(84)).rejects.toBeInstanceOf(GatewayError);
  });
});

describe("sendPayout", () => {
  const payout = {
    reference: "payout-1",
    bankAccountId: 42,
    amountCents: 10000,
    email: "org@x.test",
    description: "MY Chess Tour - KL Open",
  };

  beforeEach(() => {
    m.send.mockResolvedValue({
      id: 8,
      amount: "100.00",
      state: "received",
      receipt_url: null,
    });
  });

  it("creates a send instruction and translates the answer", async () => {
    await expect(sendPayout(payout)).resolves.toMatchObject({
      id: 8,
      outcome: "pending",
      rawStatus: "received",
      amountCents: 10000,
      receiptUrl: null,
    });
    expect(m.send).toHaveBeenCalledWith({
      bank_account_id: 42,
      amountCents: 10000,
      description: "MY Chess Tour - KL Open",
      email: "org@x.test",
      reference: "payout-1",
      send_recipient_receipt: true,
    });
  });

  it("keeps the description within CHIP's 140 characters", async () => {
    await sendPayout({ ...payout, description: "x".repeat(300) });
    expect(m.send.mock.calls[0][0].description).toHaveLength(140);
  });

  it("sends only characters CHIP accepts", async () => {
    await sendPayout({
      ...payout,
      description:
        "MY Chess Tour - Penang's Rapid & Blitz: Kejohanan #3 – Café",
    });
    const { description } = m.send.mock.calls[0][0];
    expect(description).toMatch(/^[A-Za-z0-9 ._\-/@()]+$/);
    expect(description).toBe(
      "MY Chess Tour - Penangs Rapid Blitz Kejohanan 3 Cafe",
    );
  });

  it.each([
    ["the documented 403 for balance", 403, true, "insufficient_balance"],
    ["the sandbox's 400 for balance", 400, true, "insufficient_balance"],
    ["400", 400, false, "refused"],
    ["422", 422, false, "refused"],
    ["401 (our credentials or clock)", 401, false, "not_sent"],
    ["403 (our IP isn't on CHIP's allowlist)", 403, false, "not_sent"],
    ["429 (rate limit)", 429, false, "not_sent"],
    ["408", 408, false, "unclear"],
    ["500", 500, false, "unclear"],
    ["503", 503, false, "unclear"],
  ])("reports %s as its kind", async (_label, status, balance, kind) => {
    m.send.mockRejectedValue(new ChipSendError(status, "why", balance));
    const err = await sendPayout(payout).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ kind, status, body: "why" });
  });

  it("passes a network failure on as it is", async () => {
    m.send.mockRejectedValue(new TypeError("fetch failed"));
    await expect(sendPayout(payout)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("getPayout", () => {
  it.each([
    ["completed", "completed"],
    ["rejected", "failed"],
    ["deleted", "failed"],
    ["accepted", "pending"],
  ])("reads %s as %s", async (state, outcome) => {
    m.instruction.mockResolvedValue({
      id: 8,
      amount: "250.50",
      state,
      receipt_url: "https://chip.test/r/8",
    });
    await expect(getPayout(8)).resolves.toEqual({
      id: 8,
      outcome,
      rawStatus: state,
      amountCents: 25050,
      receiptUrl: "https://chip.test/r/8",
      failureReason: `send_instruction_${state}`,
    });
  });
});

describe("budget requests", () => {
  it("raises the send limit and returns the request's id", async () => {
    m.increase.mockResolvedValue({ id: 78, status: "pending" });
    await expect(requestBudget(85300)).resolves.toBe(78);
    expect(m.increase).toHaveBeenCalledWith(85300);
  });

  it.each([
    ["pending", "pending"],
    ["expired", "expired"],
    ["approved", "approved"],
    ["success", "approved"],
  ])("reads %s as %s", async (status, expected) => {
    m.limit.mockResolvedValue({ id: 78, status, expiry_reason: "why" });
    await expect(getBudgetRequest(78)).resolves.toEqual({
      status: expected,
      expiryReason: "why",
    });
  });
});

describe("listTransfersSince", () => {
  const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`;
  const since = Date.parse(day(20));

  const limit = (d: number, over: Partial<ChipSendLimit> = {}) => ({
    id: d,
    transaction_type: "out",
    status: "success",
    amount: 50,
    fee: 1,
    created_at: day(d),
    ...over,
  });

  function pages(...days: number[][]) {
    m.limits.mockImplementation(async (page: number) => ({
      results: days[page - 1].map((d) => limit(d)),
      meta: { pagination: { total_pages: days.length } },
    }));
  }

  it("reads newest first and stops once a page is too old", async () => {
    pages([30, 28], [26, 24], [15, 14], [10, 9]);
    const found = await listTransfersSince(since);
    expect(m.limits.mock.calls).toEqual([[1], [2], [3]]);
    expect(found).toHaveLength(6);
    expect(found[0]).toEqual({
      gatewayPayoutId: null,
      amountCents: 5000,
      feeCents: 100,
      createdAt: Date.parse(day(30)),
    });
  });

  it("starts from the last page when CHIP lists the oldest first", async () => {
    pages([9, 10], [14, 15], [24, 26], [28, 30]);
    await listTransfersSince(since);
    expect(m.limits.mock.calls).toEqual([[1], [4], [3], [2]]);
  });

  it("leaves out money coming in and what didn't go through", async () => {
    m.limits.mockResolvedValue({
      results: [
        limit(30, { transaction_type: "in" }),
        limit(29, { status: "expired" }),
        limit(28, { send_instruction_id: 88231 }),
      ],
      meta: { pagination: { total_pages: 1 } },
    });
    await expect(listTransfersSince(since)).resolves.toEqual([
      {
        gatewayPayoutId: 88231,
        amountCents: 5000,
        feeCents: 100,
        createdAt: Date.parse(day(28)),
      },
    ]);
  });
});
