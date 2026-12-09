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

import { PUT } from "../route";
import { appIdFor } from "@/test/identity";
import ms from "@/i18n/messages/ms.json";

const AUTH_SUB = "bbbbbbbb-0000-0000-0000-000000000001";
const USER = appIdFor(AUTH_SUB);

function put(body: unknown, cookie?: string) {
  return PUT(
    new NextRequest("http://localhost/api/v1/me/locale", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: AUTH_SUB } },
    error: null,
  });
  mockEq.mockResolvedValue({ error: null });
});

describe("PUT /api/v1/me/locale", () => {
  it.each(["en", "ms"])(
    "saves %s as the signed-in user's language",
    async (locale) => {
      const res = await put({ locale });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { locale } });
      expect(mockFrom).toHaveBeenCalledWith("users");
      expect(mockUpdate).toHaveBeenCalledWith({ locale });
      expect(mockEq).toHaveBeenCalledWith("id", USER);
    },
  );

  it("refuses a signed-out caller, in the cookie's language", async () => {
    mockGetClaims.mockResolvedValue({ data: null, error: null });

    const res = await put({ locale: "ms" }, "NEXT_LOCALE=ms");

    expect(res.status).toBe(401);
    expect((await res.json()).error).toEqual({
      code: "UNAUTHORIZED",
      message: ms.Errors.authRequired,
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown language", { locale: "fr" }],
    ["an upper-case code", { locale: "MS" }],
    ["no language", {}],
    ["a number", { locale: 1 }],
  ])("refuses %s", async (_label, body) => {
    const res = await put(body);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({
      code: "VALIDATION_ERROR",
      message: "locale must be 'en' or 'ms'",
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("refuses a body that isn't JSON", async () => {
    const res = await put("{");

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
  });

  it("answers 500 without detail when the save fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockEq.mockResolvedValue({ error: { message: "db down" } });

    const res = await put({ locale: "ms" });

    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
  });
});
