import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, mockRpc, result, requests } = vi.hoisted(() => {
  const result: { data: unknown; error: unknown } = { data: [], error: null };
  const requests: { data: unknown; error: unknown } = { data: [], error: null };
  function builderFor(table: string) {
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "neq"]) {
      builder[m] = vi.fn(() => builder);
    }
    builder.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(table === "payouts" ? result : requests).then(onfulfilled);
    return builder;
  }
  return {
    result,
    requests,
    mockFrom: vi.fn((table: string) => builderFor(table)),
    mockRpc: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

import { loadAdminPayoutQueue } from "../admin-queue";

const rawPayout = {
  id: "p-1",
  early_payout_request_id: null,
  superseded_by: null,
  status: "paid",
  amount_cents: 10000,
  failure_reason: null,
  gateway_receipt_url: "https://gateway.test/r/1",
  gateway_payout_id: 8,
  budget: null,
  created_at: "2026-10-01T00:00:00Z",
  processed_at: "2026-10-02T00:00:00Z",
  recipient_org_id: "org-1",
  tournament: { id: "t-1", name: "KL Open", organizer: { id: "org-1", name: "KL Chess" } },
  recipient: { id: "org-1", name: "KL Chess" },
  bank: { bank_name: "Maybank", account_number: "514000001234", status: "verified" },
};

const rawCandidate = {
  tournament_id: "t-2",
  tournament_name: "Penang Open",
  end_date: "2026-11-01",
  organizing_organization: "Penang Chess",
  recipient_organization: "Penang Chess",
  is_beneficiary: false,
  available_cents: 5000,
  block_reason: null,
  recipient_problem: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  result.data = [rawPayout];
  result.error = null;
  requests.data = [];
  requests.error = null;
  mockRpc.mockResolvedValue({ data: [rawCandidate], error: null });
});

describe("loadAdminPayoutQueue", () => {
  it("never lets the full account number out", async () => {
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts[0].bank).toEqual({
      bank_name: "Maybank",
      account_last4: "1234",
      status: "verified",
    });
    expect(JSON.stringify(data)).not.toContain("514000001234");
  });

  it("marks a beneficiary payout, so it stands out on the review screen", async () => {
    result.data = [{ ...rawPayout, recipient_org_id: "org-2" }];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts[0].is_beneficiary).toBe(true);
  });

  it("flags a pending payout parked on a budget request still pending", async () => {
    const budget = { approved_at: null, expired_at: null };
    result.data = [
      { ...rawPayout, status: "pending", budget },
      { ...rawPayout, id: "p-2", status: "pending", budget: { ...budget, approved_at: "2026-10-01T05:00:00Z" } },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts.map((p) => p.awaiting_budget)).toEqual([true, false]);
  });

  it("lists early requests not yet sent beside the transfers, newest first", async () => {
    result.data = [{ ...rawPayout, early_payout_request_id: 3, created_at: "2026-10-01T00:00:00Z" }];
    requests.data = [
      {
        id: 4,
        status: "pending",
        amount_cents: 2500,
        requested_at: "2026-10-05T00:00:00Z",
        tournament: rawPayout.tournament,
      },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts.map((p) => [p.id, p.request_id, p.kind, p.request_status, p.payout_id])).toEqual([
      ["request-4", 4, "early", "pending", null],
      ["p-1", 3, "early", "approved", "p-1"],
    ]);
    expect(mockFrom).toHaveBeenCalledWith("early_payout_requests");
  });

  it("offers a retry only on the latest failed transfer of an early request", async () => {
    const failed = { ...rawPayout, status: "failed", early_payout_request_id: 3, failure_reason: "x" };
    result.data = [
      failed,
      { ...failed, id: "p-2", superseded_by: "p-3" },
      { ...rawPayout, id: "p-4", status: "failed", failure_reason: "x" },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts.map((p) => p.can_retry)).toEqual([true, false, false]);
  });

  it("offers no retry of a request whose earlier transfer completed after all", async () => {
    const failed = { ...rawPayout, status: "failed", early_payout_request_id: 3, failure_reason: "superseded_by_late_paid" };
    result.data = [
      failed,
      { ...rawPayout, id: "p-2", early_payout_request_id: 3 },
      { ...failed, id: "p-3", early_payout_request_id: 4 },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts.map((p) => p.can_retry)).toEqual([false, false, true]);
  });

  it("offers a re-send only on an approved payout not yet out with the gateway", async () => {
    result.data = [
      rawPayout,
      { ...rawPayout, id: "p-2", status: "pending", processed_at: null, gateway_payout_id: null },
      { ...rawPayout, id: "p-3", status: "processing", processed_at: null, gateway_payout_id: null },
      { ...rawPayout, id: "p-4", status: "processing", processed_at: null },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts.map((p) => p.can_resend)).toEqual([false, true, true, false]);
  });

  it("states a failure in words, not the gateway's raw response", async () => {
    result.data = [
      {
        ...rawPayout,
        status: "failed",
        failure_reason: 'gateway_400: {"message":"raw detail"}',
      },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts[0].failure_reason).toBe("The transfer could not be completed.");
  });

  it("keeps the stored reason alongside, so an admin can see what the gateway said", async () => {
    result.data = [
      {
        ...rawPayout,
        status: "failed",
        failure_reason: 'gateway_400: {"message":"raw detail"}',
      },
    ];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts[0].failure_detail).toBe('gateway_400: {"message":"raw detail"}');
  });

  it("has no failure detail on a payout that didn't fail", async () => {
    result.data = [{ ...rawPayout, failure_reason: "send_instruction_failed" }];
    const { data } = await loadAdminPayoutQueue();
    expect(data?.payouts[0].failure_reason).toBeNull();
    expect(data?.payouts[0].failure_detail).toBeNull();
  });

  it("says why a candidate can't be paid, block before recipient", async () => {
    mockRpc.mockResolvedValue({
      data: [
        { ...rawCandidate, block_reason: "refund_pending", recipient_problem: "agreement_not_current" },
        { ...rawCandidate, tournament_id: "t-3", recipient_problem: "agreement_not_current" },
        { ...rawCandidate, tournament_id: "t-4" },
      ],
      error: null,
    });
    const { data } = await loadAdminPayoutQueue();
    expect(data?.candidates[0].blocked).toMatch(/refund has not settled/i);
    expect(data?.candidates[1].blocked).toMatch(/Organizer Agreement/);
    expect(data?.candidates[2].blocked).toBeNull();
  });

  it("reports a failed load from any source", async () => {
    result.error = { message: "payouts down" };
    expect((await loadAdminPayoutQueue()).error).toBe("payouts down");

    result.error = null;
    requests.error = { message: "requests down" };
    expect((await loadAdminPayoutQueue()).error).toBe("requests down");
    requests.error = null;

    result.error = null;
    mockRpc.mockResolvedValue({ data: null, error: { message: "rpc down" } });
    expect((await loadAdminPayoutQueue()).error).toBe("rpc down");
  });
});
