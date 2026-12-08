import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockFrom, mockRpc, mockGetClaims, mockHasPermission } = vi.hoisted(
  () => {
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "maybeSingle"]) {
      builder[m] = vi.fn(() => builder);
    }
    builder.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve({
        data: { id: "org", approval_status: "approved" },
        error: null,
      }).then(onfulfilled);
    return {
      mockFrom: vi.fn(() => builder),
      mockRpc: vi.fn(),
      mockGetClaims: vi.fn(),
      mockHasPermission: vi.fn(),
    };
  },
);

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetClaims,
  hasOrgPermission: mockHasPermission,
}));

import { GET } from "../route";

const ORG_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const get = () =>
  GET(
    new NextRequest(
      `http://localhost/api/v1/organizations/${ORG_ID}/winners-due`,
    ),
    { params: Promise.resolve({ orgId: ORG_ID }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({ id: "user-1" });
  mockHasPermission.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET winners-due", () => {
  it("lists the organization's tournaments waiting for winners", async () => {
    mockRpc.mockResolvedValue({
      data: [
        {
          tournament_id: "t-1",
          organization_id: ORG_ID,
          name: "Merdeka Open",
          end_date: "2026-12-06",
          venue_today: "2026-12-08",
          distribution: "platform",
        },
      ],
      error: null,
    });
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        {
          tournament_id: "t-1",
          name: "Merdeka Open",
          end_date: "2026-12-06",
          platform_prizes: true,
        },
      ],
    });
    expect(mockHasPermission).toHaveBeenCalledWith(
      "user-1",
      ORG_ID,
      "tournament.edit",
    );
    expect(mockRpc).toHaveBeenCalledWith("tournaments_awaiting_winners", {
      p_organization_id: ORG_ID,
    });
  });

  it("needs tournament.edit", async () => {
    mockHasPermission.mockResolvedValue(false);
    const res = await get();
    expect(res.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("500s when the list fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const res = await get();
    expect(res.status).toBe(500);
  });
});
