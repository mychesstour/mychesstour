import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetClaims, mockRpc, mockFire } = vi.hoisted(() => ({
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockFire: vi.fn(),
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

vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/prizes/returns", () => ({ firePrizeReturn: mockFire }));

import { POST } from "../route";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const RETURN_ID = "bbbbbbbb-0000-0000-0000-000000000001";

const refire = (id = RETURN_ID) =>
  POST(
    new Request(`http://localhost/api/v1/admin/prize-returns/${id}/refire`, {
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
  mockFire.mockResolvedValue("returned");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/prize-returns/[id]/refire", () => {
  it("rejects a malformed id", async () => {
    expect((await refire("nope")).status).toBe(400);
    expect(mockFire).not.toHaveBeenCalled();
  });

  it("requires a signed-in platform admin", async () => {
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    expect((await refire()).status).toBe(401);
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: ADMIN_USER_ID } },
      error: null,
    });
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await refire()).status).toBe(403);
    expect(mockFire).not.toHaveBeenCalled();
  });

  it("re-fires with a CHIP check first and answers with the outcome", async () => {
    const res = await refire();
    expect(res.status).toBe(200);
    expect(mockFire).toHaveBeenCalledWith(RETURN_ID, { reconcile: true });
    expect((await res.json()).data).toEqual({
      return_id: RETURN_ID,
      outcome: "returned",
    });
  });

  it("answers 200 with a refusal, so the admin learns why nothing moved", async () => {
    mockFire.mockResolvedValue("in_flight");
    const res = await refire();
    expect(res.status).toBe(200);
    expect((await res.json()).data.outcome).toBe("in_flight");
  });

  it("is a 404 for an unknown return", async () => {
    mockFire.mockResolvedValue("not_found");
    expect((await refire()).status).toBe(404);
  });
});
