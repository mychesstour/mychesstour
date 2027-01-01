import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────────

const mockRedirect = vi.hoisted(() =>
  vi.fn().mockImplementation((url: string) => {
    const err = new Error(`NEXT_REDIRECT:${url}`);
    (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};303;`;
    throw err;
  }),
);

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock(
  "@/app/admin/applications/[id]/_components/ApplicationDetailClient",
  () => ({
    default: vi.fn().mockReturnValue(null),
  }),
);

const mockLoadPlanHistory = vi.hoisted(() => vi.fn());
vi.mock("@/services/organizations/pricing-plan", () => ({
  loadPlanHistory: mockLoadPlanHistory,
}));
vi.mock("@/app/admin/applications/[id]/_components/PricingPlanCard", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

const mockGetClaims = vi.hoisted(() => vi.fn());
const mockRpc = vi.hoisted(() => vi.fn());

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));

// The page now issues three differently-shaped queries (organizations →
// .is().single(); bank account → .eq().order().limit().maybeSingle();
// documents → .eq().order()), so the builder has to be chainable rather than a
// fixed chain. The bank account query gets its own builder, because its
// .order() continues the chain where the documents query's resolves. The
// individual spies are still shared, which is what the assertions below read.
const mockSingle = vi.hoisted(() => vi.fn());
const mockMaybeSingle = vi.hoisted(() => vi.fn());
const mockOrder = vi.hoisted(() => vi.fn());
const mockIs = vi.hoisted(() => vi.fn());
const mockEq = vi.hoisted(() => vi.fn());
const mockSelect = vi.hoisted(() => vi.fn());
const mockBankOrder = vi.hoisted(() => vi.fn());
const mockBankLimit = vi.hoisted(() => vi.fn());
const mockFrom = vi.hoisted(() => vi.fn());
const mockCreateSignedUrl = vi.hoisted(() => vi.fn());
const mockAdminRpc = vi.hoisted(() => vi.fn());

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: mockFrom,
    rpc: mockAdminRpc,
    storage: { from: vi.fn(() => ({ createSignedUrl: mockCreateSignedUrl })) },
  },
}));

// ── Fixtures ───────────────────────────────────────────────────────────────

const APP_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const NOT_UUID = "not-a-uuid";

function makeApplicationDetail() {
  return {
    id: APP_ID,
    name: "Penang Chess Club",
    description: "Community club",
    links: [{ label: "Website", url: "https://penangchess.org" }],
    email: "penang@chess.my",
    phone: "+60123456789",
    created_at: "2026-02-22T10:00:00Z",
    applicant: {
      id: "cccccccc-0000-0000-0000-000000000001",
      first_name: "Lee",
      last_name: "Wei Hao",
      email: "weihao@gmail.com",
      created_at: "2026-01-15T00:00:00Z",
      players: null,
    },
  };
}

async function importPage() {
  const { default: AdminApplicationDetailPage } = await import("../page");
  return AdminApplicationDetailPage;
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("AdminApplicationDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    const builder = {
      select: mockSelect,
      eq: mockEq,
      is: mockIs,
      order: mockOrder,
      single: mockSingle,
      maybeSingle: mockMaybeSingle,
    };
    mockAdminRpc.mockResolvedValue({ data: [], error: null });
    mockSelect.mockReturnValue(builder);
    mockEq.mockReturnValue(builder);
    mockIs.mockReturnValue(builder);
    const bankBuilder = {
      select: vi.fn(() => bankBuilder),
      eq: vi.fn(() => bankBuilder),
      order: mockBankOrder,
      limit: mockBankLimit,
      maybeSingle: mockMaybeSingle,
    };
    mockBankOrder.mockReturnValue(bankBuilder);
    mockBankLimit.mockReturnValue(bankBuilder);
    mockFrom.mockImplementation((table: string) =>
      table === "organization_bank_accounts" ? bankBuilder : builder,
    );

    // Defaults for the two queries added alongside the KYB review sections.
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockOrder.mockResolvedValue({ data: [], error: null });
    mockCreateSignedUrl.mockResolvedValue({
      data: { signedUrl: "https://signed.example/doc" },
      error: null,
    });

    mockRedirect.mockImplementation((url: string) => {
      const err = new Error(`NEXT_REDIRECT:${url}`);
      (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};303;`;
      throw err;
    });
  });

  it("redirects to /admin/applications when ID is not a valid UUID", async () => {
    const AdminApplicationDetailPage = await importPage();
    await expect(
      AdminApplicationDetailPage({ params: Promise.resolve({ id: NOT_UUID }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/admin/applications");
  });

  it("redirects to /auth/login when user is not authenticated", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null } });

    const AdminApplicationDetailPage = await importPage();
    await expect(
      AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/auth/login");
  });

  it("redirects to / when user lacks admin permission", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
    mockRpc.mockResolvedValue({ data: false, error: null });

    const AdminApplicationDetailPage = await importPage();
    await expect(
      AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/");
  });

  it("redirects to /admin/applications when DB query fails", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: null, error: { message: "DB error" } });

    const AdminApplicationDetailPage = await importPage();
    await expect(
      AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/admin/applications");
  });

  it("redirects to /admin/applications when application is not found", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: null, error: null });

    const AdminApplicationDetailPage = await importPage();
    await expect(
      AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) }),
    ).rejects.toThrow("NEXT_REDIRECT:/admin/applications");
  });

  it("renders the page when admin is authenticated and data is found", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });

    const AdminApplicationDetailPage = await importPage();
    const result = await AdminApplicationDetailPage({
      params: Promise.resolve({ id: APP_ID }),
    });

    expect(result).not.toBeNull();
    expect(result).toBeDefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("checks admin permission with correct parameters", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });

    const AdminApplicationDetailPage = await importPage();
    await AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) });

    expect(mockRpc).toHaveBeenCalledWith("has_global_permission", {
      p_permission: "platform.org_application.read",
    });
  });

  it("queries organization with correct ID and excludes deleted records", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });

    const AdminApplicationDetailPage = await importPage();
    await AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) });

    expect(mockFrom).toHaveBeenCalledWith("organizations");
    expect(mockEq).toHaveBeenCalledWith("id", APP_ID);
    expect(mockIs).toHaveBeenCalledWith("deleted_at", null);
  });

  it("passes only the last 4 digits of the account number to the client", async () => {
    // The reviewer needs to recognise the account, not read it. Masking here in
    // the server component keeps the full number out of the client bundle
    // entirely — the same rule the API follows.
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });
    mockMaybeSingle.mockResolvedValue({
      data: {
        bank_name: "Maybank",
        bank_code: "MBBEMYKL",
        account_holder: "Penang Chess Club",
        account_number: "514012345678",
        status: "pending",
        rejection_reason: null,
      },
      error: null,
    });

    const AdminApplicationDetailPage = await importPage();
    const result = await AdminApplicationDetailPage({
      params: Promise.resolve({ id: APP_ID }),
    });

    const rendered = JSON.stringify(result);
    expect(rendered).toContain("5678");
    expect(rendered).not.toContain("514012345678");
  });

  it("tells the client how long an active pending account has waited and whether CHIP has it (#554)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });
    mockMaybeSingle.mockResolvedValue({
      data: {
        id: "bbbbbbbb-0000-0000-0000-000000000001",
        is_active: true,
        gateway_bank_account_id: null,
        verified_at: null,
        created_at: "2026-12-05T08:00:00Z",
        bank_name: "Maybank",
        bank_code: "MBBEMYKL",
        account_holder: "Penang Chess Club",
        account_number: "514012345678",
        status: "pending",
        rejection_reason: null,
        gateway_bank_holder_name: null,
      },
      error: null,
    });

    const AdminApplicationDetailPage = await importPage();
    const result = await AdminApplicationDetailPage({
      params: Promise.resolve({ id: APP_ID }),
    });
    vi.useRealTimers();

    const rendered = JSON.stringify(result);
    expect(rendered).toContain('"waiting":"4 days"');
    expect(rendered).toContain('"registered_with_gateway":false');
  });

  it("shows the newest bank account, so a rejected application's deactivated one still appears", async () => {
    // Rejecting an application deactivates its account (#582); filtering on
    // is_active would show the reviewer "No bank account on file".
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });

    const AdminApplicationDetailPage = await importPage();
    await AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) });

    expect(mockBankOrder).toHaveBeenCalledWith("created_at", {
      ascending: false,
    });
    expect(mockBankLimit).toHaveBeenCalledWith(1);
  });

  describe("pricing plan", () => {
    const PLANS = [
      {
        id: 1,
        plan: "standard",
        reason: null,
        created_at: "2026-12-01T00:00:00Z",
      },
    ];

    async function planCard(status: string, allowed: string[]) {
      mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
      mockRpc.mockImplementation(
        async (_fn: string, args: { p_permission: string }) => ({
          data: ["platform.org_application.read", ...allowed].includes(
            args.p_permission,
          ),
          error: null,
        }),
      );
      mockSingle.mockResolvedValue({
        data: makeApplicationDetail(),
        error: null,
      });
      mockOrder.mockResolvedValue({
        data: [{ id: 1, status, submitted_at: "2026-11-01T00:00:00Z" }],
        error: null,
      });
      mockLoadPlanHistory.mockResolvedValue(PLANS);
      const Page = await importPage();
      const page = await Page({ params: Promise.resolve({ id: APP_ID }) });
      return page.props.children[1].props.pricingPlan;
    }
    const READ = "platform.org_pricing_plan.read";
    const UPDATE = "platform.org_pricing_plan.update";

    it("is shown for an approved organization", async () => {
      expect((await planCard("approved", [READ, UPDATE])).props).toEqual({
        organizationId: APP_ID,
        plans: PLANS,
        canChange: true,
      });
      expect((await planCard("approved", [READ])).props.canChange).toBe(false);
    });

    it("isn't loaded without the permission or before approval", async () => {
      expect(await planCard("approved", [UPDATE])).toBeNull();
      expect(await planCard("pending", [READ, UPDATE])).toBeNull();
      expect(mockLoadPlanHistory).not.toHaveBeenCalled();
    });
  });

  it("signs each document URL server-side with a 5-minute expiry", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });
    mockOrder.mockResolvedValue({
      data: [
        {
          id: "dddddddd-0000-0000-0000-000000000001",
          storage_path: "users/u1/org-kyb/ros.pdf",
          original_filename: "ros.pdf",
        },
      ],
      error: null,
    });

    const AdminApplicationDetailPage = await importPage();
    await AdminApplicationDetailPage({ params: Promise.resolve({ id: APP_ID }) });

    expect(mockCreateSignedUrl).toHaveBeenCalledWith(
      "users/u1/org-kyb/ros.pdf",
      300,
    );
  });

  it("passes the application's history to the client, oldest first (#582)", async () => {
    // A resubmission is a new application row, so the history is where the
    // reviewer sees what was asked for last time.
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });

    const historyOrder = vi.fn().mockResolvedValue({
      data: [
        {
          id: 2,
          status: "pending",
          review_note: null,
          submitted_at: "2026-02-22T10:00:00Z",
          reviewed_at: null,
          entity_type: "society",
          registration_number: "PPM-001",
          registered_name: "Persatuan Catur Pulau Pinang",
          past_tournament_refs: "Penang Open 2025",
          submitter: { first_name: "Lee", last_name: "Wei Hao" },
          reviewer: null,
        },
        {
          id: 1,
          status: "rejected",
          review_note: "SSM certificate unreadable",
          submitted_at: "2026-02-20T10:00:00Z",
          reviewed_at: "2026-02-21T10:00:00Z",
          entity_type: "company",
          registration_number: "202001234567",
          registered_name: "Penang Chess Sdn Bhd",
          past_tournament_refs: null,
          submitter: { first_name: "Lee", last_name: "Wei Hao" },
          reviewer: { first_name: "Admin", last_name: null },
        },
      ],
      error: null,
    });
    const historyBuilder = {
      select: vi.fn(() => historyBuilder),
      eq: vi.fn(() => historyBuilder),
      order: historyOrder,
    };
    const defaultFrom = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) =>
      table === "organization_applications"
        ? historyBuilder
        : defaultFrom(table),
    );

    const AdminApplicationDetailPage = await importPage();
    const result = await AdminApplicationDetailPage({
      params: Promise.resolve({ id: APP_ID }),
    });

    expect(historyBuilder.eq).toHaveBeenCalledWith("organization_id", APP_ID);
    expect(historyOrder).toHaveBeenCalledWith("id", {
      ascending: true,
    });
    const props = (
      result as unknown as {
        props: { children: { props: { application: Record<string, unknown> } }[] };
      }
    ).props.children[1].props.application;
    expect(props.history).toEqual([
      {
        id: 2,
        event: "submitted",
        review_note: null,
        created_at: "2026-02-20T10:00:00Z",
        actor: { first_name: "Lee", last_name: "Wei Hao" },
      },
      {
        id: 3,
        event: "rejected",
        review_note: "SSM certificate unreadable",
        created_at: "2026-02-21T10:00:00Z",
        actor: { first_name: "Admin", last_name: null },
      },
      {
        id: 4,
        event: "resubmitted",
        review_note: null,
        created_at: "2026-02-22T10:00:00Z",
        actor: { first_name: "Lee", last_name: "Wei Hao" },
      },
    ]);
    expect(props).toMatchObject({
      status: "pending",
      review_note: null,
      entity_type: "society",
      registration_number: "PPM-001",
      registered_name: "Persatuan Catur Pulau Pinang",
      past_tournament_refs: "Penang Open 2025",
    });
  });

  it("passes the registered name to the review", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockRpc.mockResolvedValue({ data: true, error: null });
    mockSingle.mockResolvedValue({ data: makeApplicationDetail(), error: null });
    const namesBuilder = {
      select: vi.fn(() => namesBuilder),
      eq: vi.fn(() => namesBuilder),
      order: vi.fn().mockResolvedValue({
        data: [
          {
            id: 7,
            status: "pending",
            review_note: null,
            submitted_at: "2026-02-22T10:00:00Z",
            reviewed_at: null,
            entity_type: "company",
            registration_number: "202001234567",
            registered_name: "KL Chess Club Sdn Bhd",
            past_tournament_refs: null,
            submitter: null,
            reviewer: null,
          },
        ],
        error: null,
      }),
    };
    const defaultFrom = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) =>
      table === "organization_applications"
        ? namesBuilder
        : defaultFrom(table),
    );

    const AdminApplicationDetailPage = await importPage();
    const result = await AdminApplicationDetailPage({
      params: Promise.resolve({ id: APP_ID }),
    });

    expect(namesBuilder.eq).toHaveBeenCalledWith("organization_id", APP_ID);
    expect(JSON.stringify(result)).toContain(
      '"registered_name":"KL Chess Club Sdn Bhd"',
    );
  });
});
