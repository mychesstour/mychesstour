import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

interface Row {
  id: number | string;
  [column: string]: unknown;
}

const { db, mockAccounts, mockGetLimit, mockIncrease, mockAlert } = vi.hoisted(
  () => ({
    db: {
      payouts: [] as Row[],
      requests: [] as Row[],
      fail: {} as Record<string, { code?: string; message: string }>,
      beforeInsert: null as (() => void) | null,
    },
    mockAccounts: vi.fn(),
    mockGetLimit: vi.fn(),
    mockIncrease: vi.fn(),
    mockAlert: vi.fn(),
  }),
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const rows = table === "payouts" ? db.payouts : db.requests;
      const filters: Array<(r: Row) => boolean> = [];
      let op: "select" | "insert" | "update" = "select";
      let value: Record<string, unknown> = {};
      let one = false;
      const run = () => {
        const failure = db.fail[`${op} ${table}`];
        if (failure) return { data: null, error: failure };
        if (op === "insert") {
          db.beforeInsert?.();
          if (rows.some((r) => !r.approved_at && !r.expired_at)) {
            return {
              data: null,
              error: { code: "23505", message: "uq_send_budget_requests_one_pending" },
            };
          }
          const row = { id: rows.length + 1, approved_at: null, expired_at: null, ...value };
          rows.push(row);
          return { data: row, error: null };
        }
        const hits = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "update") {
          for (const r of hits) Object.assign(r, value);
          return { data: null, error: null };
        }
        return { data: one ? (hits[0] ?? null) : hits, error: null };
      };
      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
        is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), b),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
        insert: (v: Record<string, unknown>) => ((op = "insert"), (value = v), b),
        update: (v: Record<string, unknown>) => ((op = "update"), (value = v), b),
        maybeSingle: () => ((one = true), b),
        single: () => ((one = true), b),
        then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) =>
          Promise.resolve().then(run).then(ok, no),
      };
      return b;
    },
  },
}));

vi.mock("@/services/chip/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/chip/send")>()),
  getChipSendAccounts: mockAccounts,
  getChipSendLimit: mockGetLimit,
  increaseChipSendLimit: mockIncrease,
}));

vi.mock("../balance", () => ({ alertBudgetRequested: mockAlert }));

import { ChipSendError } from "@/services/chip/send";
import { topUpSendBudget } from "../send-budget";

function payout(id: string, amount: number, extra: Record<string, unknown> = {}): Row {
  return {
    id,
    amount_cents: amount,
    status: "pending",
    processed_at: null,
    send_budget_request_id: null,
    ...extra,
  };
}

function givenBalance(current: number, convertible = 100000) {
  mockAccounts.mockResolvedValue({
    results: [
      {
        currency: "MYR",
        current_balance: current,
        convertible_balance_from_statement: convertible,
      },
    ],
  });
}

function givenPendingRequest() {
  db.requests.push({ id: 1, gateway_budget_request_id: 77, approved_at: null, expired_at: null });
}

const pointers = () =>
  Object.fromEntries(db.payouts.map((p) => [p.id, p.send_budget_request_id]));

beforeEach(() => {
  vi.clearAllMocks();
  db.payouts = [payout("a", 30000), payout("b", 20000), payout("c", 40000)];
  db.requests = [];
  db.fail = {};
  db.beforeInsert = null;
  givenBalance(0);
  mockIncrease.mockResolvedValue({ id: 78 });
  mockAlert.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("topUpSendBudget", () => {
  it("does nothing when no payout came up short", async () => {
    expect(await topUpSendBudget([])).toEqual({
      short: 0,
      outcome: "none",
      requested_cents: null,
    });
    expect(mockAccounts).not.toHaveBeenCalled();
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it("asks once for every short payout and its fee, less the balance", async () => {
    givenBalance(50);
    expect(await topUpSendBudget(["a", "b", "c", "a"])).toEqual({
      short: 3,
      outcome: "requested",
      requested_cents: 85300,
    });
    expect(mockIncrease).toHaveBeenCalledOnce();
    expect(mockIncrease).toHaveBeenCalledWith(85300);
    expect(db.requests).toMatchObject([{ gateway_budget_request_id: 78, amount_cents: 85300 }]);
    expect(pointers()).toEqual({ a: 1, b: 1, c: 1 });
    expect(vi.mocked(console.warn).mock.calls.join()).toContain(
      "requested send limit 78 for 85300 cents (3 payout(s), 90300 cents with fees, balance 5000 cents)",
    );
  });

  it("tells the admins once, with the figures", async () => {
    givenBalance(50);
    await topUpSendBudget(["a", "b", "c"]);
    await runAfterCallbacks();
    expect(mockAlert).toHaveBeenCalledOnce();
    expect(mockAlert).toHaveBeenCalledWith({
      payouts: 3,
      totalCents: 90300,
      balanceCents: 5000,
      requestCents: 85300,
      capped: false,
    });
  });

  it("leaves out payouts that weren't short or have since been settled", async () => {
    db.payouts[1].processed_at = "2026-12-01T00:00:00Z";
    await topUpSendBudget(["a", "b"]);
    expect(mockIncrease).toHaveBeenCalledWith(30100);
    expect(pointers()).toEqual({ a: 1, b: null, c: null });
  });

  it("covers the payouts already waiting when a single payout is sent by hand", async () => {
    db.requests.push({
      id: 1,
      gateway_budget_request_id: 70,
      approved_at: "2026-12-01T00:00:00Z",
      expired_at: null,
    });
    db.payouts[2].send_budget_request_id = 1;
    await topUpSendBudget(["a"], { includeParked: true });
    expect(mockIncrease).toHaveBeenCalledWith(70200);
    expect(pointers()).toEqual({ a: 2, b: null, c: 2 });
  });

  it("asks for no more than CHIP can move", async () => {
    givenBalance(0, 400);
    expect((await topUpSendBudget(["a", "b", "c"])).requested_cents).toBe(40000);
    await runAfterCallbacks();
    expect(mockAlert).toHaveBeenCalledWith(
      expect.objectContaining({ requestCents: 40000, capped: true }),
    );
  });

  it("asks for the full amount when CHIP refused a send its balance seemed to cover", async () => {
    givenBalance(5000);
    await topUpSendBudget(["a"]);
    expect(mockIncrease).toHaveBeenCalledWith(30100);
  });

  it("waits on the pending request without emailing anyone again", async () => {
    givenPendingRequest();
    mockGetLimit.mockResolvedValue({ id: 77, status: "pending" });
    expect(await topUpSendBudget(["a", "b"])).toEqual({
      short: 2,
      outcome: "waiting",
      requested_cents: null,
    });
    expect(mockIncrease).not.toHaveBeenCalled();
    expect(pointers()).toEqual({ a: 1, b: 1, c: null });
    await runAfterCallbacks();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("records an expired request with CHIP's reason and replaces it", async () => {
    givenPendingRequest();
    db.payouts[0].send_budget_request_id = 1;
    mockGetLimit.mockResolvedValue({
      id: 77,
      status: "expired",
      expiry_reason: "Approval cut-off passed.",
    });
    expect((await topUpSendBudget(["a"])).outcome).toBe("requested");
    expect(db.requests[0]).toMatchObject({
      expired_at: expect.any(String),
      expiry_reason: "Approval cut-off passed.",
    });
    expect(pointers().a).toBe(2);
  });

  it.each(["approved", "success"])(
    "records a %s request as approved and asks again when still short",
    async (status) => {
      givenPendingRequest();
      mockGetLimit.mockResolvedValue({ id: 77, status, expiry_reason: null });
      expect((await topUpSendBudget(["a"])).outcome).toBe("requested");
      expect(db.requests[0].approved_at).toEqual(expect.any(String));
    },
  );

  it("assumes the pending request is live when CHIP can't be read", async () => {
    givenPendingRequest();
    mockGetLimit.mockRejectedValue(new ChipSendError(500, "down"));
    expect((await topUpSendBudget(["a"])).outcome).toBe("waiting");
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it("asks nothing of CHIP when the pending request can't be read", async () => {
    db.fail["select send_budget_requests"] = { code: "57014", message: "timeout" };
    expect((await topUpSendBudget(["a"])).outcome).toBe("unknown");
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it("throws when the short payouts can't be loaded", async () => {
    db.fail["select payouts"] = { message: "timeout" };
    await expect(topUpSendBudget(["a"])).rejects.toThrow("timeout");
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it.each([
    ["CHIP refuses the request", () => mockIncrease.mockRejectedValue(new ChipSendError(400, "no"))],
    ["the balance can't be read", () => mockAccounts.mockRejectedValue(new ChipSendError(503, "down"))],
  ])("reports unknown when %s", async (_label, arrange) => {
    arrange();
    expect((await topUpSendBudget(["a"])).outcome).toBe("unknown");
    expect(db.requests).toEqual([]);
    expect(pointers().a).toBeNull();
    await runAfterCallbacks();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("waits on the request another run recorded first", async () => {
    db.beforeInsert = givenPendingRequest;
    expect((await topUpSendBudget(["a"])).outcome).toBe("waiting");
    expect(pointers().a).toBe(1);
    await runAfterCallbacks();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("still reports the CHIP request when it can't be recorded", async () => {
    db.fail["insert send_budget_requests"] = { code: "XX000", message: "boom" };
    expect(await topUpSendBudget(["a"])).toEqual({
      short: 1,
      outcome: "requested",
      requested_cents: 30100,
    });
    await runAfterCallbacks();
    expect(mockAlert).toHaveBeenCalledOnce();
  });
});
