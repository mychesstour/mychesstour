import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockGetClaims, mockRpc, mockMaybeSingle, mockRegister } = vi.hoisted(
  () => ({
    mockGetClaims: vi.fn(),
    mockRpc: vi.fn(),
    mockMaybeSingle: vi.fn(),
    mockRegister: vi.fn(),
  }),
);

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

vi.mock("@/services/supabase/admin", () => {
  const builder: Record<string, unknown> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.maybeSingle = mockMaybeSingle;
  return { supabaseAdmin: { from: vi.fn(() => builder) } };
});

vi.mock("@/services/payouts/bank-account", () => ({
  registerOrganizationBankAccount: mockRegister,
}));

import { POST } from "../route";

const BANK_ID = "bbbbbbbb-0000-0000-0000-000000000001";

const retry = (id = BANK_ID) =>
  POST(
    new NextRequest(
      `http://localhost/api/v1/admin/bank-accounts/${id}/register`,
      {
        method: "POST",
      },
    ),
    { params: Promise.resolve({ id }) },
  );

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: BANK_ID,
    status: "pending",
    is_active: true,
    organization: { approval_status: "approved" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: "aaaaaaaa-0000-0000-0000-000000000001" } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockMaybeSingle.mockResolvedValue({ data: row(), error: null });
  mockRegister.mockResolvedValue("pending");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/bank-accounts/[id]/register", () => {
  it("refuses a malformed id", async () => {
    expect((await retry("nope")).status).toBe(400);
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("requires a platform admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await retry()).status).toBe(403);
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("registers or looks up the account and returns the outcome, without a balance alert", async () => {
    mockRegister.mockResolvedValue("verified");

    const res = await retry();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { outcome: "verified" } });
    expect(mockRegister).toHaveBeenCalledWith(BANK_ID, {
      alertOnLowBalance: false,
    });
  });

  it("is a 404 for an unknown account", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await retry()).status).toBe(404);
  });

  it("refuses an account of an organization that isn't approved", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: row({ organization: { approval_status: "pending" } }),
      error: null,
    });
    const res = await retry();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NOT_APPROVED");
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it.each([
    ["verified", true],
    ["rejected", true],
    ["pending", false],
  ])(
    "refuses an account that isn't active and pending (%s, active %s)",
    async (status, active) => {
      mockMaybeSingle.mockResolvedValue({
        data: row({ status, is_active: active }),
        error: null,
      });
      const res = await retry();
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("NOT_PENDING");
      expect(mockRegister).not.toHaveBeenCalled();
    },
  );

  it("is a 500 when the account can't be loaded", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: { message: "db down" },
    });
    expect((await retry()).status).toBe(500);
  });
});
