import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { runAfterCallbacks } from "@/test/after";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockFrom,
  mockRpc,
  mockGetClaims,
  mockHasPermission,
  mockNotifyAdmins,
  tables,
  inCalls,
} = vi.hoisted(() => {
    const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
    const inCalls: Array<[string, string, unknown]> = [];

    function makeBuilder(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "maybeSingle", "order", "neq"]) {
        b[m] = vi.fn(() => b);
      }
      b.in = vi.fn((col: string, values: unknown) => {
        inCalls.push([table, col, values]);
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
      inCalls,
      mockFrom: vi.fn((table: string) => makeBuilder(table)),
      mockRpc: vi.fn(),
      mockGetClaims: vi.fn(),
      mockHasPermission: vi.fn(),
      mockNotifyAdmins: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockFrom })),
}));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetClaims,
  hasOrgPermission: mockHasPermission,
}));
vi.mock("@/services/payouts/notify", () => ({
  notifyAdminsOfEarlyRequest: mockNotifyAdmins,
}));

import { GET, POST } from "../route";
import { EARLY_PAYOUT_CLOSED_NOTE } from "@/services/payouts/constants";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const OTHER_ORG = "bbbbbbbb-0000-4000-8000-000000000002";
const T_ID = "cccccccc-0000-4000-8000-000000000001";

const call = (orgId = ORG_ID) =>
  GET(new NextRequest(`http://localhost/api/v1/organizations/${orgId}/payouts`), {
    params: Promise.resolve({ orgId }),
  });

const overviewRow = {
  tournament_id: T_ID,
  tournament_name: "KL Open",
  tournament_status: "published",
  organizing_organization_id: ORG_ID,
  organizing_organization: "KL Chess",
  recipient_organization_id: ORG_ID,
  recipient_organization: "KL Chess",
  is_beneficiary: false,
  net_revenue_cents: 100000,
  paid_payouts_cents: 40000,
  available_cents: 60000,
  early_requests_used: 1,
  recipient_problem: null,
  early_payout_cap_cents: 10000,
  early_payout_problem: null,
};

const historyRow = {
  id: "dddddddd-0000-4000-8000-000000000001",
  tournament_id: T_ID,
  early_payout_request_id: 3,
  amount_cents: 40000,
  status: "paid",
  failure_reason: null,
  gateway_receipt_url: "https://gateway.test/r/1",
  created_at: "2026-10-01T00:00:00Z",
  processed_at: "2026-10-02T00:00:00Z",
  request: { reason: "Venue deposit" },
};

const requestRow = {
  id: 4,
  tournament_id: T_ID,
  amount_cents: 25000,
  status: "rejected",
  reason: "Prize fund",
  review_note: "Send the invoice",
  requested_at: "2026-10-05T00:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  inCalls.length = 0;
  mockGetClaims.mockResolvedValue({ id: USER_ID });
  mockHasPermission.mockResolvedValue(true);
  tables.organizations = [{ data: { id: ORG_ID, approved_at: "2026-01-01T00:00:00Z" }, error: null }];
  tables.payouts = [{ data: [historyRow], error: null }];
  tables.early_payout_requests = [{ data: [], error: null }];
  mockRpc.mockResolvedValue({ data: [overviewRow], error: null });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /organizations/[orgId]/payouts: gate", () => {
  it("400s on a malformed id", async () => {
    expect((await call("nope")).status).toBe(400);
  });

  it("401s without a session", async () => {
    mockGetClaims.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
  });

  it("404s on an unknown organization", async () => {
    tables.organizations = [{ data: null, error: null }];
    expect((await call()).status).toBe(404);
  });

  it("403s on an unapproved organization", async () => {
    tables.organizations = [{ data: { id: ORG_ID, approved_at: null }, error: null }];
    expect((await call()).status).toBe(403);
  });

  it("checks payout.read, and 403s without it", async () => {
    mockHasPermission.mockResolvedValue(false);
    expect((await call()).status).toBe(403);
    expect(mockHasPermission).toHaveBeenCalledWith(ORG_ID, "payout.read");
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

describe("GET /organizations/[orgId]/payouts", () => {
  it("returns per-tournament figures and history", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.tournaments).toEqual([
      {
        tournament_id: T_ID,
        name: "KL Open",
        status: "published",
        organizer: "KL Chess",
        recipient: { organization_id: ORG_ID, name: "KL Chess", problem: null },
        is_beneficiary: false,
        net_revenue_cents: 100000,
        paid_payouts_cents: 40000,
        available_cents: 60000,
        early_requests_used: 1,
        early_payout: { cap_cents: 10000, blocked: null },
      },
    ]);
    expect(data.payouts[0]).toMatchObject({
      tournament_name: "KL Open",
      kind: "early",
      request_status: "approved",
      amount_cents: 40000,
      reason: "Venue deposit",
      gateway_receipt_url: "https://gateway.test/r/1",
      is_beneficiary: false,
    });
  });

  it("says why an early payout can't be requested", async () => {
    mockRpc.mockResolvedValue({
      data: [{ ...overviewRow, early_payout_cap_cents: 0, early_payout_problem: "nothing_payable_early" }],
      error: null,
    });
    const { data } = await (await call()).json();
    expect(data.tournaments[0].early_payout).toEqual({
      cap_cents: 0,
      blocked: expect.stringMatching(/nothing left that can be paid out early/),
    });
  });

  it("offers no early payout on a tournament this org only receives as beneficiary", async () => {
    mockRpc.mockResolvedValue({
      data: [{ ...overviewRow, is_beneficiary: true, early_payout_problem: "beneficiary_set" }],
      error: null,
    });
    const { data } = await (await call()).json();
    expect(data.tournaments[0].early_payout).toBeNull();
  });

  it("tells the viewer whether they may request one (payout.request)", async () => {
    mockHasPermission.mockImplementation(async (_o: string, key: string) =>
      key === "payout.read",
    );
    const { data } = await (await call()).json();
    expect(data.can_request_early_payout).toBe(false);
    expect(mockHasPermission).toHaveBeenCalledWith(ORG_ID, "payout.request");
  });

  it("lists requests that never got a transfer, newest first, with a rejection's note", async () => {
    tables.early_payout_requests = [{ data: [requestRow], error: null }];
    const { data } = await (await call()).json();
    expect(data.payouts.map((p: { id: string }) => p.id)).toEqual([
      "request-4",
      historyRow.id,
    ]);
    expect(data.payouts[0]).toMatchObject({
      kind: "early",
      request_status: "rejected",
      status: "pending",
      amount_cents: 25000,
      reason: "Prize fund",
      review_note: "Send the invoice",
    });
  });

  it("shows a request closed at the end of the tournament as closed, not declined", async () => {
    tables.early_payout_requests = [
      { data: [{ ...requestRow, review_note: EARLY_PAYOUT_CLOSED_NOTE }], error: null },
    ];
    const { data } = await (await call()).json();
    expect(data.payouts[0]).toMatchObject({
      request_status: "closed",
      review_note: null,
    });
  });

  it("shows a paid transfer at what its ledger entry says left", async () => {
    tables.payouts = [
      {
        data: [
          {
            ...historyRow,
            entries: [
              { type: "gateway_fee", amount_cents: -100 },
              { type: "payout", amount_cents: -39000 },
            ],
          },
        ],
        error: null,
      },
    ];
    const { data } = await (await call()).json();
    expect(data.payouts[0].amount_cents).toBe(39000);
  });

  it("calls the automatic payout automatic, with no reason", async () => {
    tables.payouts = [
      { data: [{ ...historyRow, early_payout_request_id: null, request: null }], error: null },
    ];
    const { data } = await (await call()).json();
    expect(data.payouts[0]).toMatchObject({ kind: "automatic", reason: null });
  });

  it("reads the history of every tournament in the overview, for a beneficiary too", async () => {
    mockRpc.mockResolvedValue({
      data: [{ ...overviewRow, organizing_organization_id: OTHER_ORG, is_beneficiary: true }],
      error: null,
    });
    const { data } = await (await call()).json();
    expect(inCalls).toEqual([
      ["payouts", "tournament_id", [T_ID]],
      ["early_payout_requests", "tournament_id", [T_ID]],
    ]);
    expect(data.payouts[0].is_beneficiary).toBe(true);
  });

  it("states a lapsed recipient in words", async () => {
    mockRpc.mockResolvedValue({
      data: [{ ...overviewRow, recipient_problem: "agreement_not_current" }],
      error: null,
    });
    const { data } = await (await call()).json();
    expect(data.tournaments[0].recipient.problem).toMatch(/Organizer Agreement/);
  });

  it("shows a failure in plain language, never the gateway's raw response", async () => {
    tables.payouts = [
      {
        data: [
          {
            ...historyRow,
            status: "failed",
            failure_reason: 'gateway_400: {"message":"secret detail"}',
          },
        ],
        error: null,
      },
    ];
    const body = JSON.stringify(await (await call()).json());
    expect(body).not.toContain("secret detail");
    expect(body).toContain("The transfer could not be completed.");
  });

  it("exposes no bank details", async () => {
    const body = JSON.stringify(await (await call()).json());
    expect(body).not.toMatch(/bank|account_number|last4/i);
  });

  it("500s when the overview fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    expect((await call()).status).toBe(500);
  });

  it.each(["payouts", "early_payout_requests"])(
    "500s when the %s history fails",
    async (table) => {
      tables[table] = [{ data: null, error: { message: "db down" } }];
      expect((await call()).status).toBe(500);
    },
  );
});

// ---------------------------------------------------------------------------
// POST: early payout request
// ---------------------------------------------------------------------------

const REQUEST_ID = 9;
const validBody = { tournament_id: T_ID, amount_cents: 250000, reason: "  Venue deposit  " };

const post = (body: unknown, orgId = ORG_ID) =>
  POST(
    new NextRequest(`http://localhost/api/v1/organizations/${orgId}/payouts`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ orgId }) },
  );

describe("POST /organizations/[orgId]/payouts", () => {
  beforeEach(() => {
    tables.tournaments = [{ data: { id: T_ID }, error: null }];
    mockRpc.mockResolvedValue({ data: REQUEST_ID, error: null });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("requires payout.request, which org admins don't hold", async () => {
    mockHasPermission.mockResolvedValue(false);
    const res = await post(validBody);
    expect(res.status).toBe(403);
    expect(mockHasPermission).toHaveBeenCalledWith(ORG_ID, "payout.request");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    mockGetClaims.mockResolvedValue(null);
    expect((await post(validBody)).status).toBe(401);
  });

  it("files the request with the acting user and a trimmed reason", async () => {
    const res = await post(validBody);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { request_id: REQUEST_ID } });
    expect(mockRpc).toHaveBeenCalledWith("request_early_payout", {
      p_tournament_id: T_ID,
      p_user_id: USER_ID,
      p_amount_cents: 250000,
      p_reason: "Venue deposit",
    });
  });

  it("alerts the platform admins about the new request", async () => {
    await post(validBody);
    await runAfterCallbacks();
    expect(mockNotifyAdmins).toHaveBeenCalledWith(REQUEST_ID);
  });

  it("404s on another organization's tournament, without calling the function", async () => {
    tables.tournaments = [{ data: null, error: null }];
    expect((await post(validBody)).status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{nope"],
    ["an array", []],
    ["a malformed tournament id", { ...validBody, tournament_id: "nope" }],
    ["a fractional amount", { ...validBody, amount_cents: 10.5 }],
    ["a zero amount", { ...validBody, amount_cents: 0 }],
    ["an amount as a string", { ...validBody, amount_cents: "1000" }],
    ["a blank reason", { ...validBody, reason: "   " }],
    ["no reason", { tournament_id: T_ID, amount_cents: 1000 }],
    ["an overlong reason", { ...validBody, reason: "x".repeat(1001) }],
  ])("400s on %s", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["P0001", "EARLY_PAYOUT_NOT_ALLOWED: early_payout_limit_reached", 409, "PAYOUT_LIMIT_REACHED", /both early payouts/i],
    ["P0001", "EARLY_PAYOUT_NOT_ALLOWED: early_payout_in_flight", 409, "PAYOUT_IN_FLIGHT", /already waiting/i],
    ["23505", 'duplicate key value violates unique constraint "uq_early_payout_requests_one_pending"', 409, "PAYOUT_IN_FLIGHT", /already waiting/i],
    ["23505", 'duplicate key value violates unique constraint "uq_early_payout_requests_seq"', 409, "PAYOUT_LIMIT_REACHED", /both early payouts/i],
    ["P0001", "EARLY_PAYOUT_EXCEEDS_CAP: 600100 cents requested, 600000 cents can be paid early", 400, "PAYOUT_EXCEEDS_CAP", /RM 6,001\.00 is more than the RM 6,000\.00/],
    ["P0001", "PAYOUT_BELOW_MINIMUM: 999 cents requested, the minimum is 1000", 400, "PAYOUT_BELOW_MINIMUM", /minimum payout is RM 10\.00/],
    ["P0001", "EARLY_PAYOUT_NOT_ALLOWED: beneficiary_set", 409, "EARLY_PAYOUT_NOT_ALLOWED", /nominated organization/i],
    ["P0001", "EARLY_PAYOUT_NOT_ALLOWED: cancellation_pending", 409, "EARLY_PAYOUT_NOT_ALLOWED", /cancellation request/i],
    ["P0001", "EARLY_PAYOUT_NOT_ALLOWED: bank_account_not_verified", 409, "EARLY_PAYOUT_NOT_ALLOWED", /verified payout bank/i],
    ["P0002", "tournament x not found", 404, "NOT_FOUND", /not found/i],
    ["42501", "PAYOUT_FORBIDDEN: x", 403, "FORBIDDEN", /owner/i],
    ["40001", "serialization failure", 500, "INTERNAL_ERROR", /^Something went wrong on our end/],
  ])("maps %s %s to %i %s", async (code, message, status, errorCode, expected) => {
    mockRpc.mockResolvedValue({ data: null, error: { code, message } });
    const res = await post(validBody);
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body.error.code).toBe(errorCode);
    expect(body.error.message).toMatch(expected);
    await runAfterCallbacks();
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });
});
