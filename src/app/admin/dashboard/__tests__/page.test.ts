import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────

const mockRedirect = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/app/admin/dashboard/_components/AdminDashboardClient", () => ({
  default: vi.fn().mockReturnValue(null),
}));

const mockGetClaims = vi.hoisted(() => vi.fn());

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
  }),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));

const mockCallRoute = vi.hoisted(() => vi.fn());

vi.mock("@/lib/http/call-route", () => ({ callRoute: mockCallRoute }));

vi.mock("@/app/api/v1/admin/dashboard/route", () => ({ GET: vi.fn() }));

// ── Helpers ───────────────────────────────────────────────────

function makeDashboardPayload() {
  return {
    data: {
      stats: {
        total_users: 55,
        organizations: { total: 5, pending: 1, approved: 4, rejected: 0 },
        tournaments: { total: 15, published: 8, draft: 5, cancelled: 2 },
        total_registrations: 120,
        platform_revenue_cents: 50000,
      },
      pending_organizations: [
        {
          id: "org-1",
          name: "New Chess Club",
          email: "newclub@example.com",
          created_at: "2026-01-15T10:00:00Z",
        },
      ],
      recent_tournaments: [
        {
          id: "tour-1",
          name: "KL Open Rapid 2026",
          organization_name: "KL Chess Association",
          start_date: "2026-03-15",
          status: "published",
          current_participants: 20,
          max_participants: 120,
        },
      ],
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────

describe("AdminDashboardPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects to login when user is not authenticated", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null } });

    const { default: AdminDashboardPage } = await import("../page");
    await AdminDashboardPage();

    expect(mockRedirect).toHaveBeenCalledWith("/auth/login");
  });

  it("redirects to home when API returns no data", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockCallRoute.mockResolvedValue({ ok: false, status: 403 });

    const { default: AdminDashboardPage } = await import("../page");
    await AdminDashboardPage();

    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("renders page content when admin user is authenticated and data is available", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeDashboardPayload(),
    });

    const { default: AdminDashboardPage } = await import("../page");
    const result = await AdminDashboardPage();

    expect(result).not.toBeNull();
    expect(result).toBeDefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("reads the dashboard through the admin dashboard route", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => makeDashboardPayload(),
    });

    const { default: AdminDashboardPage } = await import("../page");
    await AdminDashboardPage();

    expect(mockCallRoute).toHaveBeenCalledWith(
      expect.any(Function),
      "/api/v1/admin/dashboard",
      {},
    );
  });

  it("redirects to home when the route throws", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockCallRoute.mockRejectedValue(new Error("Network failure"));

    const { default: AdminDashboardPage } = await import("../page");
    await AdminDashboardPage();

    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("redirects to home when API returns null data", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } } });
    mockCallRoute.mockResolvedValue({
      ok: true,
      json: async () => ({ data: null }),
    });

    const { default: AdminDashboardPage } = await import("../page");
    await AdminDashboardPage();

    expect(mockRedirect).toHaveBeenCalledWith("/");
  });
});
