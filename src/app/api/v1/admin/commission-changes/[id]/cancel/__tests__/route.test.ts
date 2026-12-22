import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { appIdFor } from "@/test/identity";
import { resetAfterCallbacks, runAfterCallbacks } from "@/test/after";

const { mockGetClaims, mockRpc, mockCancel, mockNotify } = vi.hoisted(() => ({
  mockNotify: vi.fn(),
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockCancel: vi.fn(),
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
vi.mock("@/services/commission/notify", () => ({
  notifyCommissionChange: mockNotify,
}));
vi.mock("@/services/commission/schedule", () => ({
  cancelCommissionChange: mockCancel,
}));

import { POST } from "../route";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CHANGE_ID = "4";

const CANCELLED = {
  id: 4,
  plan: "standard",
  min_cents: 200,
  rate: 9,
  effective_at: "2027-01-05T00:00:00+08:00",
  created_at: "2026-12-07T07:00:00Z",
  cancelled_at: "2026-12-07T08:00:00Z",
  scheduled_by: "Aisyah Rahman",
  cancelled_by: "Aisyah Rahman",
};

const cancel = (id = CHANGE_ID) =>
  POST(
    new NextRequest(
      `http://localhost/api/v1/admin/commission-changes/${id}/cancel`,
      {
        method: "POST",
      },
    ),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  resetAfterCallbacks();
  mockNotify.mockResolvedValue(undefined);
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN_USER_ID } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockCancel.mockResolvedValue({ data: CANCELLED, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/commission-changes/[id]/cancel", () => {
  it.each([
    "nope",
    "0",
    "1.5",
    "32768",
    "cccccccc-0000-0000-0000-000000000001",
  ])("rejects the malformed id %s", async (id) => {
    expect((await cancel(id)).status).toBe(400);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    expect((await cancel()).status).toBe(401);
  });

  it("refuses a non-admin with a 403", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await cancel()).status).toBe(403);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it("cancels the change as the admin", async () => {
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: CANCELLED });
    expect(mockCancel).toHaveBeenCalledWith({
      changeId: 4,
      adminId: appIdFor(ADMIN_USER_ID),
    });
    expect(mockNotify).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledExactlyOnceWith(CANCELLED, "cancelled");
  });

  it.each([
    ["not_found", 404, "NOT_FOUND"],
    ["already_cancelled", 409, "ALREADY_CANCELLED"],
    ["in_effect", 409, "IN_EFFECT"],
    ["forbidden", 403, "FORBIDDEN"],
  ])(
    "answers the function's %s refusal with %i",
    async (kind, status, code) => {
      mockCancel.mockResolvedValue({
        data: null,
        error: { kind, message: "x" },
      });
      const res = await cancel();
      expect(res.status).toBe(status);
      expect((await res.json()).error.code).toBe(code);
      await runAfterCallbacks();
      expect(mockNotify).not.toHaveBeenCalled();
    },
  );
});
