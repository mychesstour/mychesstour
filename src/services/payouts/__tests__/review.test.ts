import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, mockRpc, mockSign, tables, eqCalls } = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
  const eqCalls: Array<[string, string, unknown]> = [];

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "maybeSingle", "single"]) {
      b[m] = vi.fn(() => b);
    }
    b.eq = vi.fn((col: string, val: unknown) => {
      eqCalls.push([table, col, val]);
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
    eqCalls,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRpc: vi.fn(),
    mockSign: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: mockFrom,
    rpc: mockRpc,
    storage: { from: vi.fn(() => ({ createSignedUrl: mockSign })) },
  },
}));

import { ORGANIZER_AGREEMENT_VERSION } from "@/lib/reference/legal";
import { DOCUMENT_URL_TTL_SECONDS, loadPayoutReview } from "../review";

const ID = 7;
const PAYOUT = "11111111-1111-1111-1111-111111111111";
const ORG = "22222222-2222-2222-2222-222222222222";
const T = "33333333-3333-3333-3333-333333333333";

const CAP = {
  net_revenue_cents: 1000000,
  paid_payouts_cents: 0,
  live_refund_cents: 0,
  max_pct: 50,
  ceiling_cents: 500000,
  early_committed_cents: 0,
  available_cents: 1000000,
  cap_cents: 500000,
};

function transfer(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYOUT,
    status: "pending",
    failure_reason: null,
    processed_at: null,
    gateway_payout_id: null,
    superseded_by: null,
    created_at: "2026-11-02T00:00:00Z",
    bank: {
      bank_name: "Old Bank",
      account_holder: "KL Chess",
      account_number: "514100009999",
      status: "verified",
      is_active: false,
    },
    ...overrides,
  };
}

function givenPayout(
  overrides: Record<string, unknown> = {},
  organization: Record<string, unknown> = ORGANIZATION,
) {
  tables.early_payout_requests = [
    {
      data: {
        id: ID,
        tournament_id: T,
        request_seq: 1,
        amount_cents: 400000,
        reason: "Venue deposit",
        status: "pending",
        requested_at: "2026-11-01T00:00:00Z",
        reviewed_at: null,
        review_note: null,
        requester: { first_name: "Olivia", last_name: "Tan", email: "o@x.test" },
        reviewer: null,
        tournament: {
          id: T,
          name: "KL Open",
          status: "published",
          start_date: "2026-12-01",
          end_date: "2026-12-02",
          registration_closed_at: "2026-11-01T00:00:00Z",
          organization,
        },
        transfers: [],
        ...overrides,
      },
      error: null,
    },
  ];
}

const ORGANIZATION = {
          id: ORG,
          name: "KL Chess",
          applications: [
            {
              id: 1,
              status: "rejected",
              entity_type: "society",
              registration_number: "PPM-001",
              registered_name: "Old Name",
            },
            {
              id: 2,
              status: "approved",
              entity_type: "company",
              registration_number: "202601000001",
              registered_name: null,
            },
          ],
          agreements: [
            { version: "2020-01-01", accepted_at: "2020-01-02T00:00:00Z" },
            {
              version: ORGANIZER_AGREEMENT_VERSION,
              accepted_at: "2026-08-03T00:00:00Z",
            },
          ],
};

function givenRpc({ cap = CAP, problem = null as string | null } = {}) {
  mockRpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === "early_payout_cap"
        ? { data: [cap], error: null }
        : { data: problem, error: null },
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  eqCalls.length = 0;
  givenPayout();
  givenRpc();
  tables.organization_bank_accounts = [
    {
      data: {
        bank_name: "Maybank",
        account_holder: "KL Chess",
        account_number: "514100001234",
        status: "verified",
        is_active: true,
      },
      error: null,
    },
  ];
  tables.organization_documents = [
    {
      data: [
        { id: "d1", storage_path: `${ORG}/ssm.pdf`, original_filename: "ssm.pdf" },
        { id: "d2", storage_path: `${ORG}/x.pdf`, original_filename: null },
      ],
      error: null,
    },
  ];
  mockSign
    .mockResolvedValueOnce({ data: { signedUrl: "https://signed.test/ssm" }, error: null })
    .mockResolvedValueOnce({ data: null, error: { message: "nope" } });
});

describe("loadPayoutReview", () => {
  it("returns null data for a request that doesn't exist", async () => {
    tables.early_payout_requests = [{ data: null, error: null }];
    expect(await loadPayoutReview(ID)).toEqual({ data: null, error: null });
  });

  it("reports a failed load", async () => {
    tables.early_payout_requests = [{ data: null, error: { message: "db down" } }];
    expect(await loadPayoutReview(ID)).toEqual({ data: null, error: "db down" });
  });

  it("asks for the cap and blockers excluding the request itself", async () => {
    await loadPayoutReview(ID);
    expect(mockRpc).toHaveBeenCalledWith("early_payout_cap", {
      p_tournament_id: T,
      p_exclude_request_id: ID,
    });
    expect(mockRpc).toHaveBeenCalledWith("early_payout_problem", {
      p_tournament_id: T,
      p_exclude_request_id: ID,
    });
  });

  it("shows a pending request's current active account, masked to the last 4", async () => {
    const { data } = await loadPayoutReview(ID);
    expect(data?.bank_account).toEqual({
      bank_name: "Maybank",
      account_holder: "KL Chess",
      account_number_last4: "1234",
      status: "verified",
      is_active: true,
      gateway_bank_holder_name: null,
      name_check: "not_recorded",
    });
    expect(JSON.stringify(data)).not.toContain("514100001234");
    expect(eqCalls).toContainEqual(["organization_bank_accounts", "is_active", true]);
  });

  it("checks the bank's holder name against the registered name", async () => {
    tables.organization_bank_accounts = [
      {
        data: {
          bank_name: "Maybank",
          account_holder: "KL Chess",
          account_number: "514100001234",
          status: "name_mismatch",
          is_active: true,
          gateway_bank_holder_name: "KL CHESS",
        },
        error: null,
      },
    ];
    givenPayout({}, {
      id: ORG,
      name: "KL Chess",
      applications: [
        {
          id: 3,
          status: "approved",
          entity_type: "company",
          registration_number: "202601000001",
          registered_name: "KL Chess Sdn Bhd",
        },
      ],
      agreements: [],
    });

    const { data } = await loadPayoutReview(ID);

    expect(data?.organization.registered_name).toBe("KL Chess Sdn Bhd");
    expect(data?.bank_account).toMatchObject({
      gateway_bank_holder_name: "KL CHESS",
      name_check: "mismatch",
      status: "name_mismatch",
    });
  });

  it("checks against the submitted holder when there is no registered name", async () => {
    tables.organization_bank_accounts = [
      {
        data: {
          bank_name: "Maybank",
          account_holder: "KL Chess",
          account_number: "514100001234",
          status: "verified",
          is_active: true,
          gateway_bank_holder_name: "KL CHESS",
        },
        error: null,
      },
    ];

    const { data } = await loadPayoutReview(ID);

    expect(data?.organization.registered_name).toBeNull();
    expect(data?.bank_account?.name_check).toBe("match");
  });

  it("shows a reviewed request's transfer account instead", async () => {
    givenPayout({
      status: "approved",
      reviewed_at: "2026-11-02T00:00:00Z",
      transfers: [transfer()],
    });
    const { data } = await loadPayoutReview(ID);
    expect(data?.bank_account).toMatchObject({ bank_name: "Old Bank", account_number_last4: "9999" });
    expect(JSON.stringify(data)).not.toContain("514100009999");
    expect(mockRpc).not.toHaveBeenCalledWith("early_payout_problem", expect.anything());
    expect(data?.approval_blocked).toBeNull();
  });

  it("signs each document for a short while, and survives one that can't be signed", async () => {
    const { data } = await loadPayoutReview(ID);
    expect(mockSign).toHaveBeenCalledWith(`${ORG}/ssm.pdf`, DOCUMENT_URL_TTL_SECONDS);
    expect(data?.documents).toEqual([
      { id: "d1", original_filename: "ssm.pdf", url: "https://signed.test/ssm" },
      { id: "d2", original_filename: null, url: null },
    ]);
  });

  it("says whether the agreement is current", async () => {
    const current = (await loadPayoutReview(ID)).data?.organization;
    expect(current?.agreement_current).toBe(true);
    expect(current?.agreement_version).toBe(ORGANIZER_AGREEMENT_VERSION);
    expect(current?.agreement_accepted_at).toBe("2026-08-03T00:00:00Z");
    expect(current).not.toHaveProperty("agreements");
    expect(current).not.toHaveProperty("applications");
    expect(current).toMatchObject({
      application_status: "approved",
      entity_type: "company",
      registration_number: "202601000001",
    });
    givenPayout({}, {
      id: ORG,
      name: "KL Chess",
      applications: [],
      agreements: [{ version: "2020-01-01", accepted_at: "2020-01-02T00:00:00Z" }],
    });
    tables.organization_documents = [{ data: [], error: null }];
    expect((await loadPayoutReview(ID)).data?.organization.agreement_current).toBe(false);
  });

  it("explains why approval would be refused", async () => {
    givenRpc({ problem: "refund_pending" });
    const { data } = await loadPayoutReview(ID);
    expect(data?.approval_blocked).toMatch(/refund has not settled/);
  });

  it("refuses approval of a request over the current cap", async () => {
    givenRpc({ cap: { ...CAP, cap_cents: 300000 } });
    const { data } = await loadPayoutReview(ID);
    expect(data?.approval_blocked).toMatch(/more than can be paid early/);
  });

  it("offers a re-send of the transfer until it is out with the gateway", async () => {
    const first = (await loadPayoutReview(ID)).data;
    expect(first?.can_resend).toBe(false);
    expect(first?.payout_id).toBeNull();

    const approved = { status: "approved", reviewed_at: "2026-11-02T00:00:00Z" };
    givenPayout({ ...approved, transfers: [transfer()] });
    tables.organization_documents = [{ data: [], error: null }];
    const pending = (await loadPayoutReview(ID)).data;
    expect(pending?.can_resend).toBe(true);
    expect(pending?.payout_id).toBe(PAYOUT);

    givenPayout({
      ...approved,
      transfers: [transfer({ status: "processing", gateway_payout_id: 8 })],
    });
    tables.organization_documents = [{ data: [], error: null }];
    expect((await loadPayoutReview(ID)).data?.can_resend).toBe(false);
  });

  it("reads the latest transfer, and offers a retry once it has failed", async () => {
    givenPayout({
      status: "approved",
      reviewed_at: "2026-11-02T00:00:00Z",
      transfers: [
        transfer({ id: "old", status: "failed", failure_reason: "x", superseded_by: PAYOUT }),
        transfer({ status: "failed", failure_reason: "x", created_at: "2026-11-03T00:00:00Z" }),
      ],
    });
    const { data } = await loadPayoutReview(ID);
    expect(data?.payout_id).toBe(PAYOUT);
    expect(data?.status).toBe("failed");
    expect(data?.can_retry).toBe(true);
  });

  it("reads the transfer that completed after all, not its stopped retry", async () => {
    givenPayout({
      status: "approved",
      reviewed_at: "2026-11-02T00:00:00Z",
      transfers: [
        transfer({ status: "paid" }),
        transfer({ id: "retry", status: "failed", failure_reason: "superseded_by_late_paid", created_at: "2026-11-03T00:00:00Z" }),
      ],
    });
    const { data } = await loadPayoutReview(ID);
    expect(data?.payout_id).toBe(PAYOUT);
    expect(data?.status).toBe("paid");
    expect(data?.can_retry).toBe(false);
  });

  it("gives a rejection's note as its reason", async () => {
    givenPayout({
      status: "rejected",
      reviewed_at: "2026-11-02T00:00:00Z",
      review_note: "Send the invoice first",
    });
    const { data } = await loadPayoutReview(ID);
    expect(data?.request_status).toBe("rejected");
    expect(data?.review_note).toBe("Send the invoice first");
  });

  it("names the requester", async () => {
    const { data } = await loadPayoutReview(ID);
    expect(data?.requested_by).toEqual({ name: "Olivia Tan", email: "o@x.test" });
  });

  it("gives a failure in words, with the stored reason behind it for admins", async () => {
    givenPayout({
      status: "approved",
      reviewed_at: "2026-11-02T00:00:00Z",
      transfers: [
        transfer({
          status: "failed",
          failure_reason: 'gateway_422: {"message":"bank account rejected"}',
        }),
      ],
    });
    const { data } = await loadPayoutReview(ID);
    expect(data?.failure_reason).toBe("The transfer could not be completed.");
    expect(data?.failure_detail).toBe('gateway_422: {"message":"bank account rejected"}');
  });
});
