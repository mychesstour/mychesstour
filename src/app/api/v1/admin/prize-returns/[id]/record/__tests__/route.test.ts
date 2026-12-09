import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { runAfterCallbacks } from "@/test/after";
import { appIdFor } from "@/test/identity";

const { mockGetClaims, mockRpc, mockAdminRpc, mockNotify } = vi.hoisted(() => ({
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockAdminRpc: vi.fn(),
  mockNotify: vi.fn(),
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
  supabaseAdmin: { rpc: mockAdminRpc },
}));
vi.mock("@/services/prizes/returns", () => ({
  notifyPrizeReturnSettlement: mockNotify,
}));

import { POST } from "../route";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const RETURN_ID = "bbbbbbbb-0000-0000-0000-000000000001";

const record = (body: unknown, id = RETURN_ID) =>
  POST(
    new NextRequest(
      `http://localhost/api/v1/admin/prize-returns/${id}/record`,
      {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN_USER_ID } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockAdminRpc.mockResolvedValue({
    data: { newly_settled: true },
    error: null,
  });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/prize-returns/[id]/record", () => {
  it("requires a platform admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await record({ reference: "TRF-1" })).status).toBe(403);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("requires a reference", async () => {
    expect((await record({ reference: "  " })).status).toBe(400);
    expect((await record({})).status).toBe(400);
    expect((await record("not json")).status).toBe(400);
    expect((await record({ reference: "x".repeat(201) })).status).toBe(400);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("records the return under the admin, with the stuck threshold, and emails the funder after", async () => {
    const res = await record({ reference: " TRF-1 " });
    expect(res.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith("record_manual_prize_return", {
      p_return_id: RETURN_ID,
      p_admin_id: appIdFor(ADMIN_USER_ID),
      p_reference: "TRF-1",
      p_min_age: REFUND_STUCK_AFTER_INTERVAL,
    });
    expect(mockNotify).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledWith(RETURN_ID, { newly_settled: true });
  });

  it("is a 409 when the return is in flight or already made", async () => {
    mockAdminRpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "PRIZE_RETURN_NOT_RECORDABLE: in_flight",
      },
    });
    const res = await record({ reference: "TRF-1" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/last 15 minutes/);
  });

  it("is a 404 for an unknown return", async () => {
    mockAdminRpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "not found" },
    });
    expect((await record({ reference: "TRF-1" })).status).toBe(404);
  });
});
