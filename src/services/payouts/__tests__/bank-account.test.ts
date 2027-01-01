import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const { mockFrom, mockRpc, tables, updates, mockRegister, mockSendEmail } =
  vi.hoisted(() => {
    const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
    const updates: Array<{ table: string; values: unknown }> = [];

    function makeBuilder(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "not", "is", "lt", "order", "limit", "maybeSingle", "single"]) {
        b[m] = vi.fn(() => b);
      }
      b.update = vi.fn((values: unknown) => {
        updates.push({ table, values });
        return b;
      });
      b.then = (
        onfulfilled: (v: unknown) => unknown,
        onrejected?: (r: unknown) => unknown,
      ) =>
        Promise.resolve(
          tables[table]?.shift() ?? { data: null, error: null },
        ).then(onfulfilled, onrejected);
      return b;
    }

    return {
      tables,
      updates,
      mockFrom: vi.fn((table: string) => makeBuilder(table)),
      mockRpc: vi.fn(),
      mockRegister: vi.fn(),
      mockSendEmail: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/gateway/payouts", () => ({
  registerBankAccount: mockRegister,
  getBankAccount: mockGetBank,
}));

vi.mock("@/services/email/email", () => ({
  sendBankVerificationEmail: mockSendEmail,
}));

const { mockGetBank } = vi.hoisted(() => ({ mockGetBank: vi.fn() }));

const { mockBalanceAlert } = vi.hoisted(() => ({ mockBalanceAlert: vi.fn() }));
vi.mock("../balance", () => ({
  alertVerificationRefusedForBalance: mockBalanceAlert,
}));

const { mockRecordFee } = vi.hoisted(() => ({ mockRecordFee: vi.fn() }));
vi.mock("@/services/gateway-fees/record", () => ({
  recordVerificationFee: mockRecordFee,
}));

import { GatewayError } from "@/services/gateway/errors";
import type { GatewayBankAccount } from "@/services/gateway/payouts";
import {
  notifyBankVerification,
  registerActiveOrganizationBankAccount,
  registerOrganizationBankAccount,
  registerPendingBankAccounts,
  reviewBankAccountName,
  settleBankAccountVerification,
} from "../bank-account";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const BANK_ID = "22222222-2222-4222-8222-222222222222";

function bankAccount(
  over: Partial<GatewayBankAccount> = {},
): GatewayBankAccount {
  return {
    id: 84,
    reference: BANK_ID,
    outcome: "pending",
    rawStatus: "pending",
    holderName: "KL Chess Club",
    rejectionReason: null,
    ...over,
  };
}

const pendingRow = {
  id: BANK_ID,
  organization_id: ORG_ID,
  bank_code: "MBBEMYKL",
  bank_name: "Maybank",
  account_holder: "KL Chess Club",
  account_number: "157380112229",
  status: "pending",
  is_active: true,
  gateway_bank_account_id: null,
};

function queue(table: string, ...results: Array<{ data: unknown; error: unknown }>) {
  tables[table] = [...(tables[table] ?? []), ...results];
}

function queueExpectedName(registeredName: string | null = null) {
  queue("organization_bank_accounts", {
    data: { account_holder: "KL Chess Club", organization_id: ORG_ID },
    error: null,
  });
  queue("organization_applications", {
    data: registeredName ? { registered_name: registeredName } : null,
    error: null,
  });
}

function queueNotifyData(
  status: "verified" | "rejected" | "name_mismatch",
  reason: string | null = null,
) {
  queue("organization_staff", {
    data: [
      { user: { email: "Owner@x.com", first_name: "Olivia" }, roles: { name: "owner" } },
      { user: { email: "admin@x.com", first_name: "Adam" }, roles: { name: "admin" } },
      { user: { email: "member@x.com", first_name: "Mo" }, roles: { name: "member" } },
    ],
    error: null,
  });
  queue("organizations", {
    data: { name: "KL Chess Club", email: "owner@x.com" },
    error: null,
  });
  queue("organization_bank_accounts", {
    data: {
      bank_name: "Maybank",
      account_number: "157380112229",
      status,
      rejection_reason: reason,
    },
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  updates.length = 0;
  mockSendEmail.mockResolvedValue(undefined);
  mockRpc.mockResolvedValue({
    data: {
      owner: "organization",
      organization_id: ORG_ID,
      already_processed: false,
      is_active: true,
      status: "verified",
    },
    error: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("registerOrganizationBankAccount", () => {
  it("registers with our row id as the reference and persists the gateway's id", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84 }),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("pending");

    expect(mockRegister).toHaveBeenCalledWith({
      reference: BANK_ID,
      accountNumber: "157380112229",
      bankCode: "MBBEMYKL",
      holderName: "KL Chess Club",
    });
    expect(mockRpc.mock.calls).toEqual([
      [
        "record_bank_account_registration",
        { p_bank_account_id: BANK_ID, p_gateway_bank_account_id: 84 },
      ],
    ]);
    expect(mockRecordFee.mock.calls).toEqual([[BANK_ID, 84]]);
  });

  it("settles immediately when the gateway answers verified synchronously", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84, outcome: "verified", holderName: "KL CHESS CLUB" }),
    );
    queueExpectedName();
    queueNotifyData("verified");

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("verified");

    expect(mockRpc).toHaveBeenCalledWith("settle_bank_account_verification", {
      p_bank_account_id: BANK_ID,
      p_gateway_bank_account_id: 84,
      p_verified: true,
      p_reason: null,
      p_bank_holder_name: "KL CHESS CLUB",
      p_name_matched: true,
    });
    await runAfterCallbacks();
    expect(mockSendEmail).toHaveBeenCalled();
  });

  it("settles a synchronous rejection with the gateway's reason", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84, outcome: "rejected", rejectionReason: "Invalid account" }),
    );
    queueNotifyData("rejected", "Invalid account");

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("rejected");

    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_verified: false, p_reason: "Invalid account" }),
    );
  });

  it("holds a verified account in someone else's name for review, without emailing", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84, outcome: "verified", holderName: "SOMEONE ELSE" }),
    );
    queueExpectedName();
    mockRpc.mockResolvedValue({
      data: {
        owner: "organization",
        organization_id: ORG_ID,
        already_processed: false,
        is_active: true,
        status: "name_mismatch",
      },
      error: null,
    });

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("name_mismatch");

    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({
        p_verified: true,
        p_bank_holder_name: "SOMEONE ELSE",
        p_name_matched: false,
      }),
    );
    await runAfterCallbacks();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain("admin review");
  });

  it("treats an unverified sync response as pending", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84, rawStatus: "unverified" }),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("pending");
    expect(mockRpc).not.toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.anything(),
    );
  });

  it("reports an error, leaving the row pending, when the verdict can't be recorded", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84, outcome: "verified" }),
    );
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain(BANK_ID);
  });

  it.each([
    ["verified", { ...pendingRow, status: "verified" }],
    ["rejected", { ...pendingRow, status: "rejected" }],
    ["superseded", { ...pendingRow, is_active: false }],
    ["missing", null],
  ])("skips a %s row without calling the gateway", async (_label, row) => {
    queue("organization_bank_accounts", { data: row, error: null });
    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("skipped");
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("never throws when the gateway fails, and keeps account digits out of logs", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockRejectedValue(
      new GatewayError("refused", 400, '{"account_number":"157380112229 is invalid"}'),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");

    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain(BANK_ID);
    expect(logged).toContain("400");
    expect(logged).not.toContain("157380112229");
    expect(updates).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("never throws when the row load fails", async () => {
    queue("organization_bank_accounts", { data: null, error: { message: "db down" } });
    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("never throws on an unexpected error", async () => {
    mockFrom.mockImplementationOnce(() => {
      throw new Error("kaboom");
    });
    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
  });
});

describe("registerOrganizationBankAccount with too little payout balance (#552)", () => {
  const empty = new GatewayError(
    "insufficient_balance",
    400,
    '{"message":"Balance not enough. Please increase your Send Limit","code":400,"data":{}}',
  );

  it("reports it as its own outcome, leaves the row pending and alerts the admins", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockRejectedValue(empty);

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe(
      "insufficient_balance",
    );

    expect(updates).toEqual([]);
    expect(mockBalanceAlert).toHaveBeenCalledWith(BANK_ID);
    expect(console.error).toHaveBeenCalledWith(
      `Bank account ${BANK_ID}: payout balance too low for the verification fee; left pending`,
      expect.any(String),
    );
  });

  it("leaves the alert to the caller when asked", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockRejectedValue(empty);

    await registerOrganizationBankAccount(BANK_ID, { alertOnLowBalance: false });

    expect(mockBalanceAlert).not.toHaveBeenCalled();
  });

  it("treats any other gateway error as an error, with no balance alert", async () => {
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockRejectedValue(new GatewayError("unclear", 500, "oops"));

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
    expect(mockBalanceAlert).not.toHaveBeenCalled();
  });

  it("stops the pending pass at the first refusal, without alerting per account", async () => {
    const ids = [1, 2, 3, 4, 5].map(
      (n) => `2222222${n}-2222-4222-8222-222222222222`,
    );
    queue(
      "organization_bank_accounts",
      { data: ids.map((id) => ({ id })), error: null },
      ...ids.slice(0, 3).map((id) => ({ data: { ...pendingRow, id }, error: null })),
    );
    mockRegister.mockRejectedValue(empty);

    const stats = await registerPendingBankAccounts(new Date("2026-11-17T01:00:00Z"));

    expect(stats).toMatchObject({ checked: 5, insufficient_balance: 3 });
    expect(mockRegister).toHaveBeenCalledTimes(3);
    expect(mockBalanceAlert).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Pending bank accounts: payout balance too low; 2 left for the next run",
    );
  });
});

describe("registerOrganizationBankAccount on an account the gateway already has (#553)", () => {
  const registered = { ...pendingRow, gateway_bank_account_id: 84 };

  it("leaves one the gateway is still verifying pending, writing nothing", async () => {
    queue("organization_bank_accounts", { data: registered, error: null });
    mockGetBank.mockResolvedValue(
      bankAccount({ id: 84, rawStatus: "reviewing", reference: BANK_ID }),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("pending");
    expect(mockRegister).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockRecordFee).not.toHaveBeenCalled();
  });

  it("registers it again when the gateway no longer has it, and keeps the new id", async () => {
    queue("organization_bank_accounts", { data: registered, error: null });
    mockGetBank.mockResolvedValue(null);
    mockRegister.mockResolvedValue(
      bankAccount({ id: 91 }),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("pending");
    expect(mockRegister).toHaveBeenCalledWith(
      expect.objectContaining({ reference: BANK_ID }),
    );
    expect(mockRpc).toHaveBeenCalledWith("record_bank_account_registration", {
      p_bank_account_id: BANK_ID,
      p_gateway_bank_account_id: 91,
    });
    expect(mockRecordFee.mock.calls).toEqual([[BANK_ID, 91]]);
  });

  it("refuses an id that belongs to another reference", async () => {
    queue("organization_bank_accounts", { data: registered, error: null });
    mockGetBank.mockResolvedValue(
      bankAccount({ id: 84, outcome: "verified", reference: "someone-else" }),
    );

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("is an error, left pending, when the lookup fails", async () => {
    queue("organization_bank_accounts", { data: registered, error: null });
    mockGetBank.mockRejectedValue(new GatewayError("unclear", 503, "down"));

    await expect(registerOrganizationBankAccount(BANK_ID)).resolves.toBe("error");
    expect(mockRegister).not.toHaveBeenCalled();
  });
});

describe("registerActiveOrganizationBankAccount", () => {
  it("registers the organization's active row", async () => {
    queue("organization_bank_accounts", { data: { id: BANK_ID }, error: null });
    queue("organization_bank_accounts", { data: pendingRow, error: null });
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84 }),
    );

    await registerActiveOrganizationBankAccount(ORG_ID);
    expect(mockRegister).toHaveBeenCalledWith(
      expect.objectContaining({ reference: BANK_ID }),
    );
  });

  it("does nothing when there is no active row", async () => {
    queue("organization_bank_accounts", { data: null, error: null });
    await registerActiveOrganizationBankAccount(ORG_ID);
    expect(mockRegister).not.toHaveBeenCalled();
  });
});

describe("registerPendingBankAccounts", () => {
  const NOW = new Date("2026-11-17T01:00:00Z");

  it("loads every active, pending account of an approved organization past the grace period", async () => {
    queue("organization_bank_accounts", { data: [], error: null });

    await registerPendingBankAccounts(NOW);

    const builder = mockFrom.mock.results[0].value as Record<string, ReturnType<typeof vi.fn>>;
    expect(mockFrom).toHaveBeenCalledWith("organization_bank_accounts");
    expect(builder.select).toHaveBeenCalledWith("id, organizations!inner(approved_at)");
    expect(builder.eq).toHaveBeenCalledWith("is_active", true);
    expect(builder.eq).toHaveBeenCalledWith("status", "pending");
    expect(builder.is).not.toHaveBeenCalled();
    expect(builder.not).toHaveBeenCalledWith("organizations.approved_at", "is", null);
    expect(builder.lt).toHaveBeenCalledWith("created_at", "2026-11-17T00:45:00.000Z");
  });

  it("registers each row and counts what each came to", async () => {
    const OTHER_ID = "33333333-3333-4333-8333-333333333333";
    queue(
      "organization_bank_accounts",
      { data: [{ id: BANK_ID }, { id: OTHER_ID }], error: null },
      { data: pendingRow, error: null },
      { data: null, error: { message: "db down" } },
      { data: null, error: null },
    );
    mockRegister.mockResolvedValue(
      bankAccount({ id: 84 }),
    );

    const stats = await registerPendingBankAccounts(NOW);

    expect(stats).toEqual({
      checked: 2,
      verified: 0,
      rejected: 0,
      name_mismatch: 0,
      pending: 1,
      skipped: 0,
      insufficient_balance: 0,
      error: 1,
    });
    expect(mockRegister).toHaveBeenCalledOnce();
    expect(mockRegister).toHaveBeenCalledWith(
      expect.objectContaining({ reference: BANK_ID }),
    );
  });

  it("settles an account the gateway already has from its current verdict, looked up rather than registered again (#553)", async () => {
    queue(
      "organization_bank_accounts",
      { data: [{ id: BANK_ID }], error: null },
      { data: { ...pendingRow, gateway_bank_account_id: 84 }, error: null },
    );
    mockGetBank.mockResolvedValue(
      bankAccount({ id: 84, outcome: "verified", reference: BANK_ID, holderName: "KL CHESS CLUB" }),
    );
    queueExpectedName();
    queueNotifyData("verified");

    const stats = await registerPendingBankAccounts(NOW);

    expect(stats.verified).toBe(1);
    expect(mockGetBank).toHaveBeenCalledWith(84);
    expect(mockRegister).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_bank_account_id: BANK_ID, p_verified: true }),
    );
  });

  it("returns zero counts when nothing is waiting", async () => {
    queue("organization_bank_accounts", { data: [], error: null });
    await expect(registerPendingBankAccounts(NOW)).resolves.toEqual({
      checked: 0,
      verified: 0,
      rejected: 0,
      name_mismatch: 0,
      pending: 0,
      skipped: 0,
      insufficient_balance: 0,
      error: 0,
    });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("throws when the work list can't be loaded", async () => {
    queue("organization_bank_accounts", { data: null, error: { message: "db down" } });
    await expect(registerPendingBankAccounts(NOW)).rejects.toThrow(
      "failed to load pending bank accounts",
    );
  });
});

describe("settleBankAccountVerification", () => {
  it("matches the bank's name against the registered name, not the submitted holder", async () => {
    queueExpectedName("Persatuan Catur Kuala Lumpur");

    await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
      bankHolderName: "KL CHESS CLUB",
    });

    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_name_matched: false }),
    );

    vi.clearAllMocks();
    queueExpectedName("Persatuan Catur Kuala Lumpur");
    await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
      bankHolderName: "PERSATUAN CATUR KUALA LUMPUR",
    });
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_name_matched: true }),
    );
  });

  it("treats a verified answer with no name as a mismatch", async () => {
    queueExpectedName();
    await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
    });
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_bank_holder_name: null, p_name_matched: false }),
    );
  });

  it("does not look up the expected name for a rejection", async () => {
    await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: false,
      reason: "Non-Active Status",
    });
    expect(mockFrom).not.toHaveBeenCalledWith("organization_applications");
    expect(mockRpc).toHaveBeenCalledWith(
      "settle_bank_account_verification",
      expect.objectContaining({ p_verified: false, p_name_matched: false }),
    );
  });

  it("returns the lookup error without settling when the expected name can't be loaded", async () => {
    queue("organization_bank_accounts", {
      data: null,
      error: { code: "XX000", message: "db down" },
    });
    const res = await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
      bankHolderName: "KL CHESS CLUB",
    });
    expect(res).toEqual({ error: { code: "XX000", message: "db down" }, settled: false });
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("returns the RPC error without emailing", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    const res = await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: false,
    });
    expect(res).toEqual({ error: { code: "XX000", message: "boom" }, settled: false });
    await runAfterCallbacks();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("does not email on an already-processed repeat", async () => {
    mockRpc.mockResolvedValue({
      data: {
        organization_id: ORG_ID,
        already_processed: true,
        is_active: true,
        status: "verified",
      },
      error: null,
    });
    const res = await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
    });
    expect(res.settled).toBe(false);
    await runAfterCallbacks();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("does not email about a superseded account", async () => {
    mockRpc.mockResolvedValue({
      data: {
        organization_id: ORG_ID,
        already_processed: false,
        is_active: false,
        status: "verified",
      },
      error: null,
    });
    const res = await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
    });
    expect(res.settled).toBe(true);
    await runAfterCallbacks();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("an email failure does not fail the settlement", async () => {
    queueExpectedName();
    queueNotifyData("verified");
    mockSendEmail.mockRejectedValue(new Error("resend down"));
    const res = await settleBankAccountVerification({
      bankAccountId: BANK_ID,
      gatewayBankAccountId: 84,
      verified: true,
      bankHolderName: "KL CHESS CLUB",
    });
    expect(res).toEqual({ error: null, settled: true, status: "verified" });
  });
});

describe("reviewBankAccountName", () => {
  const REVIEWER = "44444444-4444-4444-8444-444444444444";

  it("records the decision and emails the organization", async () => {
    queueNotifyData("verified");

    const res = await reviewBankAccountName({
      bankAccountId: BANK_ID,
      reviewerId: REVIEWER,
      action: "confirm",
      note: "Bank shortened the name",
    });

    expect(mockRpc).toHaveBeenCalledWith("review_bank_account_name", {
      p_bank_account_id: BANK_ID,
      p_reviewer_id: REVIEWER,
      p_action: "confirm",
      p_note: "Bank shortened the name",
    });
    expect(res).toEqual({ error: null, settled: true, status: "verified" });
    await runAfterCallbacks();
    expect(mockSendEmail).toHaveBeenCalled();
  });

  it("returns the RPC error", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "NOT_UNDER_REVIEW: x" },
    });
    const res = await reviewBankAccountName({
      bankAccountId: BANK_ID,
      reviewerId: REVIEWER,
      action: "confirm",
      note: "ok",
    });
    expect(res).toEqual({
      error: { code: "P0001", message: "NOT_UNDER_REVIEW: x" },
      settled: false,
    });
  });
});

describe("notifyBankVerification", () => {
  it("emails owner/admin members and the org address, deduped, last4 only", async () => {
    queueNotifyData("rejected", "Name mismatch");

    await notifyBankVerification(ORG_ID, BANK_ID);

    const to = mockSendEmail.mock.calls.map((c) => c[0]).sort();
    expect(to).toEqual(["Owner@x.com", "admin@x.com"]);

    const params = mockSendEmail.mock.calls[0][1];
    expect(params).toMatchObject({
      orgName: "KL Chess Club",
      orgId: ORG_ID,
      bankName: "Maybank",
      accountLast4: "2229",
      verified: false,
      rejectionReason: "Name mismatch",
    });
    expect(JSON.stringify(mockSendEmail.mock.calls)).not.toContain("157380112229");
  });

  it("emails nobody about an account that is under review", async () => {
    queueNotifyData("name_mismatch");
    await notifyBankVerification(ORG_ID, BANK_ID);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("does nothing when member loading fails", async () => {
    queue("organization_staff", { data: null, error: { message: "x" } });
    queue("organizations", { data: null, error: null });
    queue("organization_bank_accounts", { data: null, error: null });
    await notifyBankVerification(ORG_ID, BANK_ID);
    await runAfterCallbacks();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});
