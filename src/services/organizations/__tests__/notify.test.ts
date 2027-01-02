import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFrom,
  tables,
  mockReview,
  mockInvitation,
  mockResponse,
  mockPlan,
  mockTerms,
  mockAlert,
  mockAdmins,
} = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "is", "single", "maybeSingle"]) {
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
    mockReview: vi.fn(),
    mockInvitation: vi.fn(),
    mockResponse: vi.fn(),
    mockPlan: vi.fn(),
    mockTerms: vi.fn(),
    mockAlert: vi.fn(),
    mockAdmins: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

vi.mock("@/services/email/email", () => ({
  sendOrganizerApplicationReviewEmail: mockReview,
  sendMemberInvitationEmail: mockInvitation,
  sendInvitationResponseEmail: mockResponse,
  sendPricingPlanChangedEmail: mockPlan,
  sendAdminPayoutAlertEmail: mockAlert,
}));
vi.mock("@/services/payouts/recipients", () => ({
  loadPlatformAdminRecipients: mockAdmins,
}));
vi.mock("@/services/commission/schedule", () => ({
  loadCommissionTerms: mockTerms,
}));

import {
  notifyAdminsOfApplication,
  notifyApplicationReviewed,
  notifyInvitationResponded,
  notifyMemberInvited,
  notifyPricingPlanChanged,
} from "../notify";

const ORG = "22222222-2222-2222-2222-222222222222";

function givenOrg(
  overrides: Record<string, unknown> = {},
  application: {
    status: string;
    review_note?: string | null;
    reviewed_at?: string | null;
    entity_type?: string;
  } = {
    status: "approved",
  },
) {
  tables.organizations = [
    {
      data: {
        id: ORG,
        name: "KL Chess Club",
        email: "club@example.com",
        applications: [
          { id: 1, status: "rejected", review_note: "An earlier rejection" },
          { id: 2, review_note: null, ...application },
        ],
        plans: [
          { id: 1, plan: "standard", created_at: "2026-12-23T04:00:00+00:00" },
        ],
        applicant: { email: "aisha@example.com", first_name: "Aisha" },
        ...overrides,
      },
      error: null,
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  mockReview.mockResolvedValue(undefined);
  mockInvitation.mockResolvedValue(undefined);
  mockResponse.mockResolvedValue(undefined);
  mockTerms.mockResolvedValue({ rate: 7, minCents: 200 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("notifyAdminsOfApplication", () => {
  const organization = { id: ORG, name: "KL Chess Club" };
  const admins = ["a@x.my", "b@x.my"].map((email) => ({
    email,
    name: "Al",
    locale: "en",
  }));

  it("emails everyone who can review it a link to the application", async () => {
    mockAdmins.mockResolvedValue(new Map(admins.map((a) => [a.email, a])));
    await notifyAdminsOfApplication(organization, "application_submitted");
    expect(mockAdmins).toHaveBeenCalledWith("platform.org_application.review");
    expect(mockAlert.mock.calls.map(([email]) => email)).toEqual([
      "a@x.my",
      "b@x.my",
    ]);
    expect(mockAlert.mock.calls[0][1]).toEqual({
      alert: "application_submitted",
      recipientName: "Al",
      organizationName: "KL Chess Club",
      detail: "The applicant can't create tournaments until it is approved.",
      path: `/admin/applications/${ORG}`,
    });
  });

  it.each([
    ["nobody can review it", () => mockAdmins.mockResolvedValue(new Map())],
    [
      "the admins can't be loaded",
      () => mockAdmins.mockRejectedValue(new Error("db down")),
    ],
  ])("logs it and doesn't throw when %s", async (_, given) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    given();
    await notifyAdminsOfApplication(organization, "application_resubmitted");
    expect(mockAlert).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("notifyApplicationReviewed", () => {
  it.each([
    ["a verified sports body", "sports_body", "sports_body", false],
    ["an unverified sports body", "sports_body", "standard", true],
    ["a company", "company", "standard", false],
  ])("tells %s its plan", async (_who, entity_type, plan, notVerified) => {
    givenOrg(
      { plans: [{ id: 1, plan, created_at: "2026-12-23T04:00:00+00:00" }] },
      { status: "approved", entity_type },
    );
    await notifyApplicationReviewed(ORG);

    expect(mockTerms).toHaveBeenCalledWith(plan);
    expect(mockReview.mock.calls[0][1].pricing).toEqual({
      plan,
      terms: { rate: 7, minCents: 200 },
      sportsBodyNotVerified: notVerified,
    });
  });

  it("emails the applicant and the contact address on approval", async () => {
    givenOrg();
    await notifyApplicationReviewed(ORG);

    expect(mockReview).toHaveBeenCalledTimes(2);
    expect(mockReview).toHaveBeenCalledWith("aisha@example.com", {
      recipientName: "Aisha",
      organizationName: "KL Chess Club",
      orgId: ORG,
      approved: true,
      rejectionReason: undefined,
      pricing: {
        plan: "standard",
        terms: { rate: 7, minCents: 200 },
        sportsBodyNotVerified: false,
      },
    }, "en");
    expect(mockReview).toHaveBeenCalledWith(
      "club@example.com",
      expect.objectContaining({ recipientName: "KL Chess Club", approved: true }), "en",
    );
  });

  it("emails a rejection only to the applicant, by their name, with the reason", async () => {
    givenOrg(
      {},
      {
        status: "rejected",
        review_note: "Missing SSM document",
        reviewed_at: "2026-12-23T04:00:00+00:00",
      },
    );
    await notifyApplicationReviewed(ORG);

    expect(mockReview).toHaveBeenCalledOnce();
    expect(mockReview).toHaveBeenCalledWith("aisha@example.com", {
      recipientName: "Aisha",
      organizationName: "KL Chess Club",
      orgId: ORG,
      approved: false,
      rejectionReason: "Missing SSM document",
      documentsDeletedAt: "2027-01-22T04:00:00.000Z",
    }, "en");
  });

  it("doesn't fall back to the contact address when a rejected applicant has no email", async () => {
    givenOrg(
      { applicant: { email: null, first_name: "Aisha" } },
      { status: "rejected", review_note: "Missing SSM document" },
    );
    await notifyApplicationReviewed(ORG);

    expect(mockReview).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("emails an address shared by applicant and contact once, by the applicant's name", async () => {
    givenOrg({ email: "AISHA@example.com" });
    await notifyApplicationReviewed(ORG);

    expect(mockReview).toHaveBeenCalledOnce();
    expect(mockReview).toHaveBeenCalledWith(
      "aisha@example.com",
      expect.objectContaining({ recipientName: "Aisha" }), "en",
    );
  });

  it("sends nothing for an application still pending", async () => {
    givenOrg({}, { status: "pending" });
    await notifyApplicationReviewed(ORG);
    expect(mockReview).not.toHaveBeenCalled();
  });

  it("logs and returns when the organization can't be loaded", async () => {
    tables.organizations = [{ data: null, error: { message: "boom" } }];
    await expect(notifyApplicationReviewed(ORG)).resolves.toBeUndefined();
    expect(mockReview).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("never throws when a send fails", async () => {
    givenOrg();
    mockReview.mockRejectedValue(new Error("resend down"));
    await expect(notifyApplicationReviewed(ORG)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("notifyMemberInvited", () => {
  const INVITER = "aaaaaaaa-0000-0000-0000-000000000001";

  function givenData(
    inviter: Record<string, unknown> | null = { first_name: "Aisha", last_name: "Rahman" },
    recipient: Record<string, unknown> | null = { first_name: "Farid" },
  ) {
    tables.organizations = [{ data: { name: "KL Chess Club" }, error: null }];
    tables.players = [{ data: inviter, error: null }];
    tables.users = [
      { data: recipient, error: null },
    ];
  }

  const invite = (extra: Record<string, unknown> = {}) =>
    notifyMemberInvited({
      orgId: ORG,
      inviterId: INVITER,
      email: "farid@example.com",
      role: "admin",
      token: "tok",
      inviterLocale: "en",
      ...extra,
    });

  it("emails the invitation, naming the inviter and the organization", async () => {
    givenData();
    await expect(invite()).resolves.toBe(true);

    expect(mockInvitation).toHaveBeenCalledWith("farid@example.com", {
      recipientName: "Farid",
      inviterName: "Aisha Rahman",
      organizationName: "KL Chess Club",
      role: "admin",
      invitationUrl: expect.stringMatching(/\/en\/invitations\/tok$/),
    }, "en");
  });

  it("writes to an existing account in its saved language", async () => {
    givenData(undefined, { first_name: "Farid", locale: "ms" });
    await invite();

    expect(mockInvitation).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        invitationUrl: expect.stringMatching(/\/ms\/invitations\/tok$/),
      }),
      "ms",
    );
  });

  it("writes to an address with no account in the inviter's language", async () => {
    givenData({ first_name: "", last_name: "" }, null);
    await invite({ inviterLocale: "ms" });

    expect(mockInvitation).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({
        recipientName: "",
        inviterName: "Seorang rakan sepasukan",
      }),
      "ms",
    );
  });

  it("greets an address with no account generically", async () => {
    givenData(undefined, null);
    await invite({ email: "new@example.com", role: "admin" });

    expect(mockInvitation).toHaveBeenCalledWith(
      "new@example.com",
      expect.objectContaining({ recipientName: "", role: "admin" }), "en",
    );
  });

  it("falls back when the inviter has no name on file", async () => {
    givenData({ first_name: "", last_name: "" });
    await invite();

    expect(mockInvitation).toHaveBeenCalledWith(
      "farid@example.com",
      expect.objectContaining({ inviterName: "A teammate" }), "en",
    );
  });

  it("returns false and sends nothing when the data can't be loaded", async () => {
    tables.organizations = [{ data: null, error: { message: "boom" } }];
    await expect(invite()).resolves.toBe(false);
    expect(mockInvitation).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("never throws when the send fails", async () => {
    givenData();
    mockInvitation.mockRejectedValue(new Error("resend down"));
    await expect(invite()).resolves.toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});

describe("notifyInvitationResponded", () => {
  const INVITATION = "eeeeeeee-0000-0000-0000-000000000001";
  const RESPONDER = "ffffffff-0000-0000-0000-000000000001";

  function givenInvitation(overrides: Record<string, unknown> = {}) {
    tables.organization_invitations = [
      {
        data: {
          id: INVITATION,
          email: "farid@example.com",
          status: "accepted",
          organization_id: ORG,
          roles: { name: "admin" },
          organizations: { name: "KL Chess Club" },
          inviter: { email: "aisha@example.com", first_name: "Aisha", deleted_at: null },
          ...overrides,
        },
        error: null,
      },
    ];
    tables.users = [{ data: { first_name: "Farid", last_name: "Ali" }, error: null }];
  }

  it("tells the inviter who accepted, as what", async () => {
    givenInvitation();
    await notifyInvitationResponded(INVITATION, RESPONDER);

    expect(mockFrom).toHaveBeenCalledWith("users");
    expect(mockResponse).toHaveBeenCalledWith("aisha@example.com", {
      recipientName: "Aisha",
      inviteeName: "Farid Ali",
      inviteeEmail: "farid@example.com",
      organizationName: "KL Chess Club",
      orgId: ORG,
      role: "admin",
      accepted: true,
    }, "en");
  });

  it("names a decliner without an account by their address", async () => {
    givenInvitation({ status: "declined" });
    await notifyInvitationResponded(INVITATION, null);

    expect(mockResponse).toHaveBeenCalledWith(
      "aisha@example.com",
      expect.objectContaining({ inviteeName: "farid@example.com", accepted: false }), "en",
    );
  });

  it("sends nothing for an invitation that wasn't answered", async () => {
    givenInvitation({ status: "revoked" });
    await notifyInvitationResponded(INVITATION, RESPONDER);
    expect(mockResponse).not.toHaveBeenCalled();
  });

  it("sends nothing when the inviter's account is gone", async () => {
    givenInvitation({ inviter: null });
    await notifyInvitationResponded(INVITATION, RESPONDER);
    givenInvitation({
      inviter: { email: "aisha@example.com", first_name: "Aisha", deleted_at: "2026-01-01" },
    });
    await notifyInvitationResponded(INVITATION, RESPONDER);
    expect(mockResponse).not.toHaveBeenCalled();
  });

  it("logs and returns when the invitation can't be loaded", async () => {
    tables.organization_invitations = [{ data: null, error: { message: "boom" } }];
    await expect(notifyInvitationResponded(INVITATION, RESPONDER)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it("never throws when the send fails", async () => {
    givenInvitation();
    mockResponse.mockRejectedValue(new Error("resend down"));
    await expect(notifyInvitationResponded(INVITATION, RESPONDER)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("notifyPricingPlanChanged", () => {
  const TERMS = { rate: 5, minCents: 200, fixed: false, next: null };
  const staff = (email: string, first_name: string, locale: string) => ({
    user: { email, first_name, locale },
    organization: { name: "KL Chess Club" },
  });

  it("emails each owner and admin in their own language", async () => {
    mockTerms.mockResolvedValue(TERMS);
    tables.organization_staff = [
      {
        data: [
          staff("aina@org.test", "Aina", "ms"),
          staff("bob@org.test", "Bob", "en"),
        ],
        error: null,
      },
    ];
    await notifyPricingPlanChanged(ORG, "sports_body");

    const params = {
      organizationName: "KL Chess Club",
      orgId: ORG,
      plan: "sports_body",
      terms: TERMS,
    };
    expect(mockPlan.mock.calls).toEqual([
      ["aina@org.test", { recipientName: "Aina", ...params }, "ms"],
      ["bob@org.test", { recipientName: "Bob", ...params }, "en"],
    ]);
    const query = mockFrom.mock.results[0].value;
    expect(query.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(query.in).toHaveBeenCalledWith("roles.name", ["owner", "admin"]);
    expect(query.is).toHaveBeenCalledWith("user.deleted_at", null);
  });

  it("logs a failure instead of throwing", async () => {
    tables.organization_staff = [{ data: null, error: { message: "down" } }];
    await expect(
      notifyPricingPlanChanged(ORG, "standard"),
    ).resolves.toBeUndefined();
    expect(mockPlan).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});
