import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockClaims, mockCan, mockOrg, mockTournaments, mockCounts, mockEq } =
  vi.hoisted(() => ({
    mockClaims: vi.fn(),
    mockCan: vi.fn(),
    mockOrg: vi.fn(),
    mockTournaments: vi.fn(),
    mockCounts: vi.fn(),
    mockEq: vi.fn(),
  }));

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockClaims,
  hasOrgPermission: mockCan,
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/registrations/participant-counts", () => ({
  loadParticipantCounts: mockCounts,
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) =>
      table === "organizations"
        ? {
            select: () => ({
              eq: () => ({ is: () => ({ maybeSingle: mockOrg }) }),
            }),
          }
        : {
            select: () => ({
              eq: (...args: unknown[]) => {
                mockEq(...args);
                return mockTournaments();
              },
            }),
          },
  }),
}));

import { GET } from "../route";

const ORG_ID = "bbbbbbbb-0000-4000-8000-000000000001";

function tournament(id: string, overrides: object = {}) {
  return {
    id,
    name: `Open ${id}`,
    start_date: "2099-05-01",
    end_date: "2099-05-02",
    timezone: "Asia/Kuala_Lumpur",
    max_participants: 32,
    status: "published",
    created_at: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

function list(query = "", orgId = ORG_ID) {
  return GET(
    new NextRequest(
      `http://localhost/api/v1/organizations/${orgId}/tournaments${query}`,
    ),
    { params: Promise.resolve({ orgId }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockClaims.mockResolvedValue({ id: "user-1" });
  mockCan.mockResolvedValue(true);
  mockOrg.mockResolvedValue({
    data: { id: ORG_ID, name: "KL Chess", approved_at: "2026-01-01" },
    error: null,
  });
  mockTournaments.mockResolvedValue({ data: [], error: null });
  mockCounts.mockResolvedValue({ counts: {}, error: null });
});

describe("GET /api/v1/organizations/:orgId/tournaments (#1212)", () => {
  it("returns a page of the organization's tournaments with their registrations", async () => {
    mockTournaments.mockResolvedValue({
      data: [
        tournament("c", { status: "cancelled" }),
        tournament("a"),
        tournament("d", { status: "draft", start_date: null, end_date: null }),
      ],
      error: null,
    });
    mockCounts.mockResolvedValue({ counts: { a: 7 }, error: null });

    const res = await list();

    expect(res.status).toBe(200);
    expect(mockEq).toHaveBeenCalledWith("organization_id", ORG_ID);
    expect(mockCan).toHaveBeenCalledWith(ORG_ID, "tournament.read");
    expect(mockCounts).toHaveBeenCalledWith(["a", "d"]);
    const { data } = await res.json();
    expect(data).toMatchObject({
      organization: { id: ORG_ID, name: "KL Chess" },
      total: 3,
      page: 1,
      pageCount: 1,
    });
    expect(data.tournaments).toEqual([
      {
        id: "a",
        name: "Open a",
        start_date: "2099-05-01",
        current_participants: 7,
        max_participants: 32,
        status: "published",
      },
      expect.objectContaining({ id: "d", start_date: null, status: "draft" }),
      expect.objectContaining({ id: "c", status: "cancelled" }),
    ]);
  });

  it("applies the filters and the page", async () => {
    mockTournaments.mockResolvedValue({
      data: [
        ...Array.from({ length: 21 }, (_, i) =>
          tournament(`rapid ${i}`, { status: "draft" }),
        ),
        tournament("blitz", { status: "draft" }),
        tournament("rapid 99"),
      ],
      error: null,
    });
    const { data } = await (await list("?q=RAPID&status=draft&page=2")).json();
    expect(data).toMatchObject({ total: 21, page: 2, pageCount: 2 });
    expect(data.tournaments).toHaveLength(1);
  });

  it.each([
    [400, () => list("", "nope")],
    [
      401,
      () => {
        mockClaims.mockResolvedValue(null);
        return list();
      },
    ],
    [
      403,
      () => {
        mockCan.mockResolvedValue(false);
        return list();
      },
    ],
    [
      403,
      () => {
        mockOrg.mockResolvedValue({
          data: { id: ORG_ID, name: "KL Chess", approved_at: null },
          error: null,
        });
        return list();
      },
    ],
    [
      404,
      () => {
        mockOrg.mockResolvedValue({ data: null, error: null });
        return list();
      },
    ],
  ])("refuses with %i without reading tournaments", async (status, call) => {
    expect((await call()).status).toBe(status);
    expect(mockTournaments).not.toHaveBeenCalled();
  });

  it.each([
    ["the organization", mockOrg],
    ["the tournaments", mockTournaments],
  ])("answers 500 when %s can't be read", async (_label, mock) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mock.mockResolvedValue({ data: null, error: { message: "down" } });
    expect((await list()).status).toBe(500);
  });

  it("answers 500 when the registrations can't be counted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockCounts.mockResolvedValue({ counts: {}, error: { message: "down" } });
    expect((await list()).status).toBe(500);
  });
});
