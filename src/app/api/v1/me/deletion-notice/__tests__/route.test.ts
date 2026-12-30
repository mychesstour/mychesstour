import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockGetClaims, mockFrom, mockUpdate, mockEq } = vi.hoisted(() => {
  const mockEq = vi.fn();
  const mockUpdate = vi.fn(() => ({ eq: mockEq }));
  return {
    mockGetClaims: vi.fn(),
    mockEq,
    mockUpdate,
    mockFrom: vi.fn(() => ({ update: mockUpdate })),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));

import { DELETE } from "../route";
import { appIdFor } from "@/test/identity";

const AUTH_SUB = "bbbbbbbb-0000-0000-0000-000000000001";

const close = () =>
  DELETE(
    new NextRequest("http://localhost/api/v1/me/deletion-notice", {
      method: "DELETE",
    }),
  );

beforeEach(() => {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: AUTH_SUB } },
    error: null,
  });
  mockEq.mockResolvedValue({ error: null });
});

describe("DELETE /api/v1/me/deletion-notice", () => {
  it("clears the notice on the signed-in user's own account", async () => {
    const res = await close();
    expect(res.status).toBe(200);
    expect(mockFrom).toHaveBeenCalledWith("users");
    expect(mockUpdate).toHaveBeenCalledWith({ deletion_cancelled_at: null });
    expect(mockEq).toHaveBeenCalledWith("id", appIdFor(AUTH_SUB));
  });

  it("refuses a signed-out caller", async () => {
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    const res = await close();
    expect(res.status).toBe(401);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("answers 500 when the update fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockEq.mockResolvedValue({ error: { message: "down" } });
    expect((await close()).status).toBe(500);
  });
});
