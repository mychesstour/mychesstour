import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRedirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
);
const mockNotFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
  notFound: mockNotFound,
}));

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock(
  "@/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_components/TournamentManageClient",
  () => ({ default: vi.fn().mockReturnValue(null) }),
);

const mockGetData = vi.hoisted(() => vi.fn());

vi.mock(
  "@/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_data/getTournamentManageData",
  () => ({ getAdminTournamentManageData: mockGetData }),
);

const { mockPermission, mockLoadPlayers } = vi.hoisted(() => ({
  mockPermission: vi.fn(),
  mockLoadPlayers: vi.fn(),
}));
vi.mock("@/services/supabase/permission", () => ({
  hasGlobalPermission: mockPermission,
}));
vi.mock("@/services/refunds/part-of-fee", () => ({
  loadRefundablePlayers: mockLoadPlayers,
}));
vi.mock("../_components/RefundPartForm", () => ({
  default: vi.fn().mockReturnValue(null),
}));

import AdminTournamentPage from "../page";

const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";

function renderPage() {
  return AdminTournamentPage({ params: Promise.resolve({ id: TOUR_ID }) });
}

function fail(status: number) {
  return { ok: false, status, code: "X", message: "x" };
}

describe("AdminTournamentPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects an unauthenticated visitor to login", async () => {
    mockGetData.mockResolvedValue(fail(401));
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/auth/login");
  });

  it("redirects a non-admin home", async () => {
    mockGetData.mockResolvedValue(fail(403));
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/");
  });

  it.each([400, 404, 500])("renders not-found on a %i", async (status) => {
    mockGetData.mockResolvedValue(fail(status));
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders the manage view in admin mode for the tournament's org", async () => {
    mockGetData.mockResolvedValue({
      ok: true,
      data: {
        tournament: {
          id: TOUR_ID,
          name: "Draft Open",
          organization: { id: ORG_ID, name: "KL Chess Club" },
        },
        stats: { total: 0, confirmed: 0, pending: 0 },
        participants: [],
        cancellationPending: false,
      },
    });

    const page = await renderPage();
    expect(mockGetData).toHaveBeenCalledWith(TOUR_ID);

    const client = (
      page.props.children as Array<{
        props: Record<string, unknown>;
      }>
    )[1];
    expect(client.props).toMatchObject({
      orgId: ORG_ID,
      viewer: "admin",
      tournament: { id: TOUR_ID },
    });
  });

  describe("refunding part of the fee", () => {
    const PLAYERS = [{ registration_id: "r1" }];

    async function formOn(status: string) {
      mockGetData.mockResolvedValue({
        ok: true,
        data: {
          tournament: { id: TOUR_ID, status, organization: { id: ORG_ID } },
        },
      });
      const page = await renderPage();
      return (page.props.children as Array<false | { props: object }>)[2];
    }

    beforeEach(() => {
      mockPermission.mockResolvedValue(true);
      mockLoadPlayers.mockResolvedValue({ data: PLAYERS });
    });

    it("is offered on a published tournament with paid players", async () => {
      expect(await formOn("published")).toMatchObject({
        props: { tournamentId: TOUR_ID, players: PLAYERS },
      });
      expect(mockPermission).toHaveBeenCalledWith("platform.refund.create");
    });

    it.each(["draft", "cancelled"])("isn't on a %s one", async (status) => {
      expect(await formOn(status)).toBe(false);
      expect(mockLoadPlayers).not.toHaveBeenCalled();
    });

    it("isn't without the permission", async () => {
      mockPermission.mockResolvedValue(false);
      expect(await formOn("published")).toBe(false);
      expect(mockLoadPlayers).not.toHaveBeenCalled();
    });

    it.each([[{ data: [] }], [{ error: { message: "db down" } }]])(
      "isn't when nobody can be loaded (%o)",
      async (loaded) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        mockLoadPlayers.mockResolvedValue(loaded);
        expect(await formOn("published")).toBe(false);
      },
    );
  });
});
