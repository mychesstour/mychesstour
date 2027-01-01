import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFrom,
  mockRpc,
  tables,
  updates,
  isCalls,
  mockAccount,
  mockSend,
  mockTopUp,
  mockSettle,
} = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
  const updates: Array<Record<string, unknown>> = [];
  const isCalls: Array<[string, unknown]> = [];

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.is = vi.fn((col: string, val: unknown) => {
      isCalls.push([col, val]);
      return b;
    });
    b.update = vi.fn((values: Record<string, unknown>) => {
      updates.push(values);
      return b;
    });
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(tables[table]?.shift() ?? { data: null, error: null }).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }

  return {
    tables,
    updates,
    isCalls,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRpc: vi.fn(),
    mockAccount: vi.fn(),
    mockSend: vi.fn(),
    mockTopUp: vi.fn(),
    mockSettle: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/gateway/payouts", () => ({
  getPayoutAccount: mockAccount,
  sendPayout: mockSend,
}));

vi.mock("../settle", () => ({ settlePayout: mockSettle }));
vi.mock("../send-budget", () => ({ topUpSendBudget: mockTopUp }));

import { GatewayError } from "@/services/gateway/errors";
import type { GatewayPayout } from "@/services/gateway/payouts";
import { executePayout } from "../execute";

const ID = "11111111-1111-4111-8111-111111111111";

function payout(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    tournament_id: "t-1",
    recipient_org_id: "org-1",
    amount_cents: 10000,
    status: "pending",
    processed_at: null,
    gateway_payout_id: null,
    send_budget_request_id: null,
    tournament: { name: "KL Open" },
    recipient: { email: "org@x.test" },
    bank: { is_active: true, status: "verified", gateway_bank_account_id: 42 },
    ...overrides,
  };
}

function givenPayout(overrides: Record<string, unknown> = {}) {
  tables.payouts = [{ data: payout(overrides), error: null }];
}

function givenRpc({
  blocked = null,
  problem = null,
  available = 10000,
  claim = { data: null, error: null },
}: {
  blocked?: string | null;
  problem?: string | null;
  available?: number;
  claim?: { data: string | null; error: unknown };
} = {}) {
  mockRpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === "tournament_payout_block_reason"
        ? { data: blocked, error: null }
        : name === "payout_recipient_problem"
          ? { data: problem, error: null }
          : name === "claim_payout_send"
            ? claim
            : { data: available, error: null },
    ),
  );
}

const claimCalls = () =>
  mockRpc.mock.calls.filter(([name]) => name === "claim_payout_send");
const released = () => updates.some((u) => u.status === "pending");

function transfer(overrides: Partial<GatewayPayout> = {}): GatewayPayout {
  return {
    id: 8,
    outcome: "pending",
    rawStatus: "received",
    amountCents: 10000,
    receiptUrl: "https://gateway.test/r/8",
    failureReason: "send_instruction_received",
    ...overrides,
  };
}

const balance = (ringgit: number) => ({
  balanceCents: Math.round(ringgit * 100),
  movableCents: 0,
  verificationFeeCents: 100,
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  updates.length = 0;
  isCalls.length = 0;
  givenRpc();
  mockAccount.mockResolvedValue(balance(1000));
  mockSend.mockResolvedValue(transfer());
  mockSettle.mockResolvedValue({ error: null, settled: true });
  mockTopUp.mockResolvedValue({ short: 1, outcome: "requested", requested_cents: 10100 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("nothing to do", () => {
  it.each([
    ["already settled", { processed_at: "2026-11-01T00:00:00Z" }],
    ["already in flight", { status: "processing", gateway_payout_id: 8 }],
  ])("skips a payout that is %s", async (_label, overrides) => {
    givenPayout(overrides);
    expect(await executePayout(ID)).toBe("skipped");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("skips a missing payout", async () => {
    tables.payouts = [{ data: null, error: null }];
    expect(await executePayout(ID)).toBe("skipped");
  });

  it("reports a failed load as an error, not a skip", async () => {
    tables.payouts = [{ data: null, error: { message: "db down" } }];
    expect(await executePayout(ID)).toBe("error");
  });

  it("never throws, even when the gateway blows up unexpectedly", async () => {
    givenPayout();
    mockAccount.mockRejectedValue(new Error("socket hang up"));
    await expect(executePayout(ID)).resolves.toBe("error");
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe("blocks", () => {
  it("fails a cancelled tournament's payout for good", async () => {
    givenPayout();
    givenRpc({ blocked: "tournament_cancelled" });
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({ paid: false, failureReason: "tournament_cancelled" }),
    );
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each(["cancellation_pending", "refund_pending"])(
    "holds, without failing, on %s",
    async (blocked) => {
      givenPayout();
      givenRpc({ blocked });
      expect(await executePayout(ID)).toBe("blocked");
      expect(mockSettle).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    },
  );

  it.each(["organization_not_approved", "agreement_not_current"])(
    "holds, without failing, when the recipient has lapsed: %s",
    async (problem) => {
      givenPayout();
      givenRpc({ problem });
      expect(await executePayout(ID)).toBe("blocked");
      expect(mockRpc).toHaveBeenCalledWith("payout_recipient_problem", {
        p_org_id: "org-1",
      });
      expect(mockSettle).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    },
  );

  it("leaves a lapsed bank account to the snapshotted-account check", async () => {
    givenPayout({ bank: { is_active: false, status: "verified", gateway_bank_account_id: 42 } });
    givenRpc({ problem: "bank_account_not_verified" });
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({ failureReason: "bank_account_not_verified" }),
    );
  });

  it("reports a failed recipient check as an error, without sending", async () => {
    givenPayout();
    mockRpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "payout_recipient_problem"
          ? { data: null, error: { message: "db down" } }
          : { data: name === "tournament_payout_block_reason" ? null : 10000, error: null },
      ),
    );
    expect(await executePayout(ID)).toBe("error");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it.each([
    ["superseded", { is_active: false, status: "verified", gateway_bank_account_id: 42 }],
    ["unverified", { is_active: true, status: "pending", gateway_bank_account_id: 42 }],
    ["unregistered", { is_active: true, status: "verified", gateway_bank_account_id: null }],
    ["missing", null],
  ])("refuses to pay a %s bank account", async (_label, bank) => {
    givenPayout({ bank });
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({ failureReason: "bank_account_not_verified" }),
    );
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("amount", () => {
  it("asks for the balance excluding this payout's own reservation", async () => {
    givenPayout();
    await executePayout(ID);
    expect(mockRpc).toHaveBeenCalledWith("available_payout_cents", {
      p_tournament_id: "t-1",
      p_exclude_payout_id: ID,
    });
  });

  it("clamps to what is available now, and records it before sending", async () => {
    givenPayout();
    givenRpc({ available: 6000 });
    await executePayout(ID);
    expect(updates[0]).toEqual({ amount_cents: 6000 });
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 6000 }),
    );
  });

  it("does not raise the amount when more has become available", async () => {
    givenPayout({ amount_cents: 4000 });
    givenRpc({ available: 10000 });
    await executePayout(ID);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 4000 }),
    );
  });

  it("fails below the minimum, without calling the gateway", async () => {
    givenPayout();
    givenRpc({ available: 999 });
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({
        paid: false,
        failureReason: "insufficient_available_balance",
      }),
    );
    expect(mockAccount).not.toHaveBeenCalled();
  });
});

describe("awaiting budget", () => {
  it("requests budget and leaves the row pending when the balance is short", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(99.99));
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(mockTopUp).toHaveBeenCalledWith([ID], { includeParked: true });
    expect(released()).toBe(false);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("requests budget when the balance covers the payout but not the fee", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(100.99));
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(mockTopUp).toHaveBeenCalledWith([ID], { includeParked: true });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends when the balance exactly covers the payout and the fee", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(101));
    expect(await executePayout(ID)).toBe("sent");
  });

  it("leaves the top-up to the daily run, which covers every short payout at once", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(1));
    const short: string[] = ["earlier"];
    expect(await executePayout(ID, { short })).toBe("awaiting_budget");
    expect(short).toEqual(["earlier", ID]);
    expect(mockTopUp).not.toHaveBeenCalled();
  });

  it("does not burn the row when the budget can't be requested", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(1));
    mockTopUp.mockResolvedValue({ short: 1, outcome: "unknown", requested_cents: null });
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("parks the payout when the gateway refuses it for balance", async () => {
    givenPayout();
    mockSend.mockRejectedValue(
      new GatewayError("insufficient_balance", 403, "Insufficient balance"),
    );
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(mockTopUp).toHaveBeenCalledWith([ID], { includeParked: true });
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  it("sends with the row id as the idempotent reference", async () => {
    givenPayout();
    await executePayout(ID);
    expect(mockSend).toHaveBeenCalledWith({
      reference: ID,
      bankAccountId: 42,
      amountCents: 10000,
      email: "org@x.test",
      description: "MY Chess Tour - KL Open",
    });
  });

  it("still says what the transfer is when the tournament has no name", async () => {
    givenPayout({ tournament: null });
    await executePayout(ID);
    expect(mockSend.mock.calls[0][0].description).toBe(
      "MY Chess Tour - tournament payout",
    );
  });

  it("marks it processing and waits for the webhook", async () => {
    givenPayout();
    expect(await executePayout(ID)).toBe("sent");
    expect(updates).toContainEqual({
      gateway_payout_id: 8,
      status: "processing",
    });
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("never lets `processing` overwrite a row the webhook already settled", async () => {
    givenPayout();
    await executePayout(ID);
    expect(isCalls).toContainEqual(["processed_at", null]);
  });

  it("settles a synchronous completion straight away, at the gateway's amount", async () => {
    givenPayout();
    mockSend.mockResolvedValue(
      transfer({ outcome: "completed", amountCents: 9950 }),
    );
    expect(await executePayout(ID)).toBe("paid");
    expect(mockSettle).toHaveBeenCalledWith({
      payoutId: ID,
      gatewayPayoutId: 8,
      paid: true,
      amountCents: 9950,
      receiptUrl: "https://gateway.test/r/8",
    });
  });

  it("books the amount it asked for when the gateway doesn't say", async () => {
    givenPayout();
    mockSend.mockResolvedValue(
      transfer({ outcome: "completed", amountCents: null }),
    );
    expect(await executePayout(ID)).toBe("paid");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 10000 }),
    );
  });

  it("settles a synchronous rejection as failed", async () => {
    givenPayout();
    mockSend.mockResolvedValue(transfer({
        outcome: "failed",
        failureReason: "send_instruction_rejected",
      }),
   );
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({
        paid: false,
        gatewayPayoutId: 8,
        failureReason: "send_instruction_rejected",
      }),
    );
  });

  it("does not call a completed transfer failed if booking it hiccups", async () => {
    givenPayout();
    mockSend.mockResolvedValue(transfer({ outcome: "completed" }));
    mockSettle.mockResolvedValue({
      error: { message: "db down" },
      settled: false,
    });
    expect(await executePayout(ID)).toBe("sent");
  });

  it("treats a rejected request as terminal, with digits redacted", async () => {
    givenPayout();
    mockSend.mockRejectedValue(
      new GatewayError("refused", 400, '{"message":"Bad account 514000001234"}'),
    );
    expect(await executePayout(ID)).toBe("failed");
    const reason = mockSettle.mock.calls[0][0].failureReason as string;
    expect(reason).toContain("gateway_400");
    expect(reason).not.toContain("514000001234");
  });

  it("hands the claim back when nothing was sent", async () => {
    givenPayout();
    mockSend.mockRejectedValue(new GatewayError("not_sent", 429, "try later"));
    expect(await executePayout(ID)).toBe("error");
    expect(updates).toContainEqual({ status: "pending" });
    expect(isCalls).toContainEqual(["gateway_payout_id", null]);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("keeps the claim when the gateway may have taken it", async () => {
    givenPayout();
    mockSend.mockRejectedValue(new GatewayError("unclear", 503, "try later"));
    expect(await executePayout(ID)).toBe("error");
    expect(released()).toBe(false);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("keeps the claim on a network failure", async () => {
    givenPayout();
    mockSend.mockRejectedValue(new TypeError("fetch failed"));
    expect(await executePayout(ID)).toBe("error");
    expect(released()).toBe(false);
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("leaves the payout pending when the recipient has no email", async () => {
    givenPayout({ recipient: { email: null } });
    expect(await executePayout(ID)).toBe("error");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

describe("claiming", () => {
  it("claims the row after its checks and before calling the gateway", async () => {
    givenPayout();
    const order: string[] = [];
    mockRpc.mockImplementation((name: string) => {
      order.push(name);
      return Promise.resolve(
        name === "claim_payout_send"
          ? { data: null, error: null }
          : name === "available_payout_cents"
            ? { data: 10000, error: null }
            : { data: null, error: null },
      );
    });
    mockSend.mockImplementation(() => {
      order.push("create");
      return Promise.resolve(transfer());
    });
    expect(await executePayout(ID)).toBe("sent");
    expect(order.slice(-2)).toEqual(["claim_payout_send", "create"]);
    expect(claimCalls()).toEqual([["claim_payout_send", { p_payout_id: ID }]]);
  });

  it("fails the payout of a tournament cancelled since the first check", async () => {
    givenPayout();
    givenRpc({ claim: { data: "tournament_cancelled", error: null } });
    expect(await executePayout(ID)).toBe("failed");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledWith(
      expect.objectContaining({ paid: false, failureReason: "tournament_cancelled" }),
    );
  });

  it("waits when a cancellation was requested since the first check", async () => {
    givenPayout();
    givenRpc({ claim: { data: "cancellation_pending", error: null } });
    expect(await executePayout(ID)).toBe("blocked");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it("stands down when another run claimed it first", async () => {
    givenPayout();
    givenRpc({ claim: { data: "not_claimable", error: null } });
    expect(await executePayout(ID)).toBe("skipped");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when the claim itself fails", async () => {
    givenPayout();
    givenRpc({ claim: { data: null, error: { code: "40P01", message: "deadlock" } } });
    expect(await executePayout(ID)).toBe("error");
    expect(mockSend).not.toHaveBeenCalled();
    expect(logged("error")).toContain("40P01: deadlock");
  });

  it("does not claim a payout parked on budget", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(1));
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(claimCalls()).toHaveLength(0);
  });

  it("hands the claim back when the gateway refuses for balance", async () => {
    givenPayout();
    mockSend.mockRejectedValue(new GatewayError("insufficient_balance", 403, "forbidden"));
    expect(await executePayout(ID)).toBe("awaiting_budget");
    expect(updates).toContainEqual({ status: "pending" });
  });

  it("finishes a row an earlier run claimed, by sending the same reference again", async () => {
    givenPayout({ status: "processing", amount_cents: 9000 });
    givenRpc({ blocked: "cancellation_pending" });
    expect(await executePayout(ID)).toBe("sent");
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ reference: ID, amountCents: 9000, bankAccountId: 42 }),
    );
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAccount).not.toHaveBeenCalled();
    expect(updates).toContainEqual({ gateway_payout_id: 8, status: "processing" });
  });

  it("leaves a claimed row alone when it can no longer be sent anywhere", async () => {
    givenPayout({ status: "processing", recipient: { email: null } });
    expect(await executePayout(ID)).toBe("error");
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });
});

function logged(level: "error" | "warn" | "info"): string {
  return vi
    .mocked(console[level])
    .mock.calls.map((args) => args.map(String).join(" "))
    .join("\n");
}

describe("logging", () => {
  it("logs a terminal failure with its reason, digits redacted", async () => {
    givenPayout();
    mockSend.mockRejectedValue(
      new GatewayError("refused", 400, '{"message":"Bad account 514000001234"}'),
    );
    await executePayout(ID);
    expect(logged("error")).toContain(`Payout ${ID}: failed (gateway_400`);
    expect(logged("error")).not.toContain("514000001234");
  });

  it("logs why the bank account can't be paid", async () => {
    givenPayout({
      bank: { is_active: false, status: "verified", gateway_bank_account_id: 42 },
    });
    await executePayout(ID);
    expect(logged("error")).toContain("failed (bank_account_not_verified)");
    expect(logged("error")).toContain("active=false");
  });

  it("logs the figures when too little is left to pay", async () => {
    givenPayout();
    givenRpc({ available: 500 });
    await executePayout(ID);
    expect(logged("error")).toContain("failed (insufficient_available_balance)");
    expect(logged("error")).toContain("500 available");
  });

  it("logs a payout parked on budget, with the balance", async () => {
    givenPayout();
    mockAccount.mockResolvedValue(balance(50));
    await executePayout(ID);
    expect(logged("warn")).toContain(
      "balance 5000 cents is below the 10000 cents payout plus 100 cents fee",
    );
  });

  it("names a failed balance read instead of a generic error", async () => {
    givenPayout();
    mockAccount.mockRejectedValue(new GatewayError("unclear", 503, "maintenance"));
    await executePayout(ID);
    expect(logged("error")).toContain("could not read the payout balance");
    expect(logged("error")).toContain("Gateway error 503");
  });

  it("includes the SQLSTATE of a database error", async () => {
    tables.payouts = [{ data: null, error: { code: "57014", message: "timeout" } }];
    await executePayout(ID);
    expect(logged("error")).toContain("57014: timeout");
  });

  it("logs a skipped payout's state", async () => {
    givenPayout({ status: "processing", gateway_payout_id: 8 });
    await executePayout(ID);
    expect(logged("info")).toContain("skipped (status processing");
  });
});
