import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { appIdFor } from "@/test/identity";

const { mockGetClaims, mockRpc, mockAdminRpc, mockPurge, chargebacks } =
  vi.hoisted(() => ({
    mockGetClaims: vi.fn(),
    mockRpc: vi.fn(),
    mockAdminRpc: vi.fn(),
    mockPurge: vi.fn(),
    chargebacks: {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { tournament_id: "tour-1" },
        error: null,
      }),
    },
  }));

vi.mock("@/services/tournaments/purge-pages", () => ({
  purgeTournamentPages: mockPurge,
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockAdminRpc, from: () => chargebacks },
}));

import { POST } from "../route";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CHARGEBACK_ID = "42";

const close = (id = CHARGEBACK_ID) =>
  POST(
    new NextRequest(`http://localhost/api/v1/admin/chargebacks/${id}/close`, {
      method: "POST",
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN_USER_ID } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockAdminRpc.mockResolvedValue({ data: null, error: null });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/chargebacks/[id]/close", () => {
  it.each(["nope", "0", "07", "-1", "1.5", "2147483648"])(
    "refuses the id %s",
    async (id) => {
      expect((await close(id)).status).toBe(400);
      expect(mockAdminRpc).not.toHaveBeenCalled();
    },
  );

  it("requires a platform admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await close()).status).toBe(403);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("closes the chargeback as lost, under the admin", async () => {
    const res = await close();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { chargeback_id: 42, status: "lost" },
    });
    expect(mockAdminRpc).toHaveBeenCalledWith("close_chargeback", {
      p_chargeback_id: 42,
      p_admin_id: appIdFor(ADMIN_USER_ID),
    });
    expect(chargebacks.eq).toHaveBeenCalledWith("id", 42);
    expect(mockPurge).toHaveBeenCalledWith("tour-1");
  });

  it("is a 404 for an unknown chargeback", async () => {
    mockAdminRpc.mockResolvedValue({ data: "not_found", error: null });
    expect((await close()).status).toBe(404);
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("is a 409 for one already resolved", async () => {
    mockAdminRpc.mockResolvedValue({ data: "not_open", error: null });
    const res = await close();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NOT_OPEN");
  });

  it("is a 500 on a database error", async () => {
    mockAdminRpc.mockResolvedValue({
      data: null,
      error: { message: "db down" },
    });
    expect((await close()).status).toBe(500);
  });
});
