import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, mockRpc, tables, mockAlert, mockNomination, mockReview, mockResponse } = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "single", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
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
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRpc: vi.fn(),
    mockAlert: vi.fn(),
    mockNomination: vi.fn(),
    mockReview: vi.fn(),
    mockResponse: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/email/email", () => ({
  sendAdminPayoutAlertEmail: mockAlert,
  sendBeneficiaryNominationEmail: mockNomination,
  sendPayoutReviewEmail: mockReview,
  sendNominationResponseEmail: mockResponse,
}));

import {
  notifyAdminsOfEarlyRequest,
  notifyAdminsOfFailedPayout,
  notifyBeneficiaryNominated,
  notifyEarlyPayoutReviewed,
  notifyNominationResponded,
} from "../notify";
import { EARLY_PAYOUT_CLOSED_NOTE, PAYOUT_MAX_FAILURES } from "../constants";

const REQUEST_ID = 7;

const TOURNAMENT = { name: "KL Open", organizer: { name: "KL Chess Club" } };

function givenRequest(overrides: Record<string, unknown> = {}) {
  tables.early_payout_requests = [
    {
      data: {
        amount_cents: 400000,
        reason: "Venue deposit",
        tournament: TOURNAMENT,
        ...overrides,
      },
      error: null,
    },
  ];
}

function givenAdmins(rows: unknown[]) {
  mockRpc.mockResolvedValue({ data: rows, error: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  mockAlert.mockResolvedValue(undefined);
  mockNomination.mockResolvedValue(undefined);
  mockReview.mockResolvedValue(undefined);
  mockResponse.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("notifyAdminsOfEarlyRequest", () => {
  it("emails every platform admin, once per address, linking to the review page", async () => {
    givenRequest();
    givenAdmins([
      { email: "a@x.test", first_name: "Aida" },
      { email: "A@x.test", first_name: "Aida again" },
      { email: "b@x.test", first_name: null },
      { email: null, first_name: "No email" },
    ]);

    await notifyAdminsOfEarlyRequest(REQUEST_ID);

    expect(mockRpc).toHaveBeenCalledWith("list_global_permission_holders", {
      p_permission: "platform.payout.read",
    });
    expect(mockAlert).toHaveBeenCalledTimes(2);
    expect(mockAlert).toHaveBeenCalledWith("A@x.test", {
      alert: "early_request",
      recipientName: "Aida again",
      tournamentName: "KL Open",
      organizationName: "KL Chess Club",
      amountCents: 400000,
      detail: "Reason given: Venue deposit",
      path: `/admin/payouts/${REQUEST_ID}`,
    });
    expect(mockAlert).toHaveBeenCalledWith(
      "b@x.test",
      expect.objectContaining({ recipientName: "there" }),
    );
  });

  it("logs and gives up when the request can't be loaded", async () => {
    tables.early_payout_requests = [{ data: null, error: { message: "db down" } }];
    await notifyAdminsOfEarlyRequest(REQUEST_ID);
    expect(mockAlert).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      `Early payout request ${REQUEST_ID}: failed to load admin alert data`,
      "db down",
    );
  });

  it("never throws when the admin lookup fails", async () => {
    givenRequest();
    mockRpc.mockResolvedValue({ data: null, error: { message: "rpc down" } });
    await expect(notifyAdminsOfEarlyRequest(REQUEST_ID)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("admin alert failed"),
      "rpc down",
    );
  });

  it("logs, rather than throws, when an email fails", async () => {
    givenRequest();
    givenAdmins([
      { email: "a@x.test", first_name: "Aida" },
      { email: "b@x.test", first_name: "Bala" },
    ]);
    mockAlert.mockRejectedValueOnce(new Error("resend down"));

    await notifyAdminsOfEarlyRequest(REQUEST_ID);

    expect(mockAlert).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Failed to send 1/2 admin payout alert(s)"),
      ["resend down"],
    );
  });

  it("says so when there is nobody to alert", async () => {
    givenRequest();
    givenAdmins([]);
    await notifyAdminsOfEarlyRequest(REQUEST_ID);
    expect(mockAlert).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("no platform admins to alert"),
    );
  });
});

describe("notifyAdminsOfFailedPayout", () => {
  const PAYOUT_ID = "11111111-1111-4111-8111-111111111111";

  function givenFailure(
    overrides: Record<string, unknown> = {},
    failures: { data: unknown; error: unknown } = { data: 1, error: null },
  ) {
    tables.payouts = [
      {
        data: {
          amount_cents: 93000,
          tournament_id: "t-1",
          recipient_org_bank_acc_id: "bank-1",
          early_payout_request_id: null,
          sent_at: "2026-12-20T01:00:00Z",
          failure_reason: "send_instruction_rejected",
          tournament: { name: "KL Open" },
          recipient: { name: "KL Chess Club" },
          ...overrides,
        },
        error: null,
      },
    ];
    mockRpc.mockImplementation(async (fn: string) =>
      fn === "payout_failures_in_a_row"
        ? failures
        : { data: [{ email: "a@x.test", first_name: "Aida" }], error: null },
    );
  }

  const detail = () => mockAlert.mock.calls[0][1].detail as string;

  it("says why it failed and that the daily run tries again", async () => {
    givenFailure();
    await notifyAdminsOfFailedPayout(PAYOUT_ID);
    expect(mockRpc).toHaveBeenCalledWith("payout_failures_in_a_row", {
      p_tournament_id: "t-1",
      p_bank_acc_id: "bank-1",
    });
    expect(mockAlert).toHaveBeenCalledExactlyOnceWith("a@x.test", {
      alert: "payout_failed",
      recipientName: "Aida",
      tournamentName: "KL Open",
      organizationName: "KL Chess Club",
      amountCents: 93000,
      detail: expect.stringContaining("Failure 1 of 3 to this bank account."),
      path: "/admin/payouts",
    });
    expect(detail()).toMatch(/^The transfer .+ The next daily run tries again\.$/);
  });

  it.each([PAYOUT_MAX_FAILURES, PAYOUT_MAX_FAILURES + 1])(
    "says the daily run has stopped after %i failures",
    async (count) => {
      givenFailure({}, { data: count, error: null });
      await notifyAdminsOfFailedPayout(PAYOUT_ID);
      expect(detail()).toContain(
        `failed ${count} times in a row to this bank account, so the daily run has stopped trying`,
      );
    },
  );

  it("points to the request's page for an early payout, which isn't retried", async () => {
    givenFailure({ early_payout_request_id: 7 });
    await notifyAdminsOfFailedPayout(PAYOUT_ID);
    expect(detail()).toContain("isn't tried again automatically");
    expect(mockAlert.mock.calls[0][1].path).toBe("/admin/payouts/7");
    expect(mockRpc).not.toHaveBeenCalledWith("payout_failures_in_a_row", expect.anything());
  });

  it("gives only the reason when the payout never reached the bank", async () => {
    givenFailure({ sent_at: null, failure_reason: "tournament_cancelled" });
    await notifyAdminsOfFailedPayout(PAYOUT_ID);
    expect(detail()).not.toContain("daily run");
    expect(detail()).not.toBe("");
  });

  it("still alerts when the failures can't be counted", async () => {
    givenFailure({}, { data: null, error: { message: "db down" } });
    await notifyAdminsOfFailedPayout(PAYOUT_ID);
    expect(mockAlert).toHaveBeenCalledOnce();
    expect(detail()).not.toContain("null");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("failed to count its failed payouts"),
      "db down",
    );
  });

  it("logs and gives up when the payout can't be loaded", async () => {
    tables.payouts = [{ data: null, error: { message: "db down" } }];
    await notifyAdminsOfFailedPayout(PAYOUT_ID);
    expect(mockAlert).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("failed to load admin alert data"),
      "db down",
    );
  });
});

describe("notifyBeneficiaryNominated", () => {
  const T_ID = "22222222-2222-2222-2222-222222222222";
  const NOMINEE = "33333333-3333-3333-3333-333333333333";

  function givenNomination() {
    tables.tournaments = [
      { data: { name: "KL Open", organizer: { name: "KL Chess Club" } }, error: null },
    ];
    tables.organizations = [
      { data: { name: "Selangor Chess" }, error: null },
      { data: [{ name: "Selangor Chess", email: "hello@selangor.test" }], error: null },
    ];
    tables.organization_staff = [
      {
        data: [
          { user: { email: "owner@selangor.test", first_name: "Siti" }, roles: { name: "owner" } },
          { user: { email: "member@selangor.test", first_name: "Max" }, roles: { name: "member" } },
        ],
        error: null,
      },
    ];
  }

  it("emails the nominee's owners/admins and contact address", async () => {
    givenNomination();
    await notifyBeneficiaryNominated(T_ID, NOMINEE);

    expect(mockNomination).toHaveBeenCalledTimes(2);
    expect(mockNomination).toHaveBeenCalledWith("owner@selangor.test", {
      recipientName: "Siti",
      nomineeOrgId: NOMINEE,
      nomineeName: "Selangor Chess",
      organizerName: "KL Chess Club",
      tournamentName: "KL Open",
    }, "en");
    expect(mockNomination).toHaveBeenCalledWith(
      "hello@selangor.test",
      expect.objectContaining({ recipientName: "Selangor Chess" }), "en",
    );
    expect(mockNomination).not.toHaveBeenCalledWith("member@selangor.test", expect.anything());
  });

  it("never throws when the data can't be loaded", async () => {
    tables.tournaments = [{ data: null, error: { message: "db down" } }];
    await expect(notifyBeneficiaryNominated(T_ID, NOMINEE)).resolves.toBeUndefined();
    expect(mockNomination).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("failed to load nomination email data"),
      "db down",
    );
  });
});

describe("notifyNominationResponded", () => {
  const T_ID = "22222222-2222-2222-2222-222222222222";
  const ORGANIZER = "44444444-4444-4444-4444-444444444444";
  const NOMINEE = "33333333-3333-3333-3333-333333333333";

  function givenResponse() {
    tables.tournaments = [
      { data: { name: "KL Open", organization_id: ORGANIZER }, error: null },
    ];
    tables.organizations = [
      { data: { name: "Selangor Chess" }, error: null },
      { data: [{ name: "KL Chess Club", email: "hello@klchess.test" }], error: null },
    ];
    tables.organization_staff = [
      {
        data: [
          { user: { email: "owner@klchess.test", first_name: "Aisha" }, roles: { name: "owner" } },
          { user: { email: "member@klchess.test", first_name: "Max" }, roles: { name: "member" } },
        ],
        error: null,
      },
    ];
  }

  it.each([true, false])(
    "emails the organizer's owners/admins and contact address (accepted=%s)",
    async (accepted) => {
      givenResponse();
      await notifyNominationResponded(T_ID, NOMINEE, accepted);

      expect(mockResponse).toHaveBeenCalledTimes(2);
      expect(mockResponse).toHaveBeenCalledWith("owner@klchess.test", {
        recipientName: "Aisha",
        organizerOrgId: ORGANIZER,
        tournamentId: T_ID,
        nomineeName: "Selangor Chess",
        tournamentName: "KL Open",
        accepted,
      }, "en");
      expect(mockResponse).toHaveBeenCalledWith(
        "hello@klchess.test",
        expect.objectContaining({ recipientName: "KL Chess Club", accepted }), "en",
      );
      expect(mockResponse).not.toHaveBeenCalledWith("member@klchess.test", expect.anything());
    },
  );

  it("never throws when the data can't be loaded", async () => {
    tables.tournaments = [{ data: null, error: { message: "db down" } }];
    await expect(notifyNominationResponded(T_ID, NOMINEE, true)).resolves.toBeUndefined();
    expect(mockResponse).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("failed to load nomination response email data"),
      "db down",
    );
  });

  it("never throws when a send fails", async () => {
    givenResponse();
    mockResponse.mockRejectedValue(new Error("resend down"));
    await expect(notifyNominationResponded(T_ID, NOMINEE, false)).resolves.toBeUndefined();
  });
});

describe("notifyEarlyPayoutReviewed", () => {
  function givenReviewed(overrides: Record<string, unknown> = {}) {
    tables.early_payout_requests = [
      {
        data: {
          status: "rejected",
          amount_cents: 250000,
          review_note: "Send the invoice first",
          tournament: { name: "KL Open", organization_id: "org-1" },
          ...overrides,
        },
        error: null,
      },
    ];
    tables.organization_staff = [
      {
        data: [{ user: { email: "owner@x.test", first_name: "Olivia" }, roles: { name: "owner" } }],
        error: null,
      },
    ];
    tables.organizations = [{ data: [], error: null }];
  }

  it("emails the organizing organization the rejection and its reason", async () => {
    givenReviewed();
    await notifyEarlyPayoutReviewed(REQUEST_ID);
    expect(mockReview).toHaveBeenCalledWith("owner@x.test", {
      recipientName: "Olivia",
      tournamentName: "KL Open",
      amountCents: 250000,
      outcome: "declined",
      rejectionReason: "Send the invoice first",
    }, "en");
  });

  it("emails an approval", async () => {
    givenReviewed({ status: "approved", review_note: "Fine" });
    await notifyEarlyPayoutReviewed(REQUEST_ID);
    expect(mockReview).toHaveBeenCalledWith(
      "owner@x.test",
      expect.objectContaining({ outcome: "approved", rejectionReason: undefined }), "en",
    );
  });

  it("says a request nobody reviewed was closed, not declined", async () => {
    givenReviewed({ review_note: EARLY_PAYOUT_CLOSED_NOTE });
    await notifyEarlyPayoutReviewed(REQUEST_ID);
    expect(mockReview).toHaveBeenCalledWith(
      "owner@x.test",
      expect.objectContaining({ outcome: "closed", rejectionReason: undefined }), "en",
    );
  });

  it("sends nothing for a request that hasn't been reviewed", async () => {
    givenReviewed({ status: "pending", review_note: null });
    await notifyEarlyPayoutReviewed(REQUEST_ID);
    expect(mockReview).not.toHaveBeenCalled();
  });
});
