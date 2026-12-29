import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetAfterCallbacks, runAfterCallbacks } from "@/test/after";
import { appIdFor } from "@/test/identity";

const { mockGetClaims, mockRpc, mockChange, mockNotify } = vi.hoisted(() => ({
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockChange: vi.fn(),
  mockNotify: vi.fn(),
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/organizations/pricing-plan", () => ({
  changeOrganizationPlan: mockChange,
}));
vi.mock("@/services/organizations/notify", () => ({
  notifyPricingPlanChanged: mockNotify,
}));

import { POST } from "../route";

const ADMIN = "aaaaaaaa-0000-0000-0000-000000000001";
const ORG = "bbbbbbbb-0000-0000-0000-000000000001";
const VALID = { plan: "sports_body", reason: " Certificate 12/2026 " };

const change = (body: unknown, id = ORG) =>
  POST(
    new NextRequest(
      `http://localhost/api/v1/admin/organizations/${id}/pricing-plan`,
      {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  resetAfterCallbacks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockChange.mockResolvedValue({ ok: true, previousPlan: "standard" });
  mockNotify.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/organizations/[id]/pricing-plan", () => {
  it("changes the plan with the reason, then emails", async () => {
    const res = await change(VALID);
    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("has_global_permission", {
      p_permission: "platform.org_pricing_plan.update",
    });
    expect(mockChange).toHaveBeenCalledExactlyOnceWith({
      adminId: appIdFor(ADMIN),
      organizationId: ORG,
      plan: "sports_body",
      reason: "Certificate 12/2026",
    });
    expect(mockNotify).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledExactlyOnceWith(ORG, "sports_body");
  });

  it("refuses a visitor and a user without the permission", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await change(VALID)).status).toBe(403);
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    expect((await change(VALID)).status).toBe(401);
    expect(mockChange).not.toHaveBeenCalled();
  });

  it.each([
    ["a blank reason", { ...VALID, reason: "   " }],
    ["no reason", { plan: "sports_body" }],
    ["a reason that isn't text", { ...VALID, reason: 12 }],
    ["a reason that is too long", { ...VALID, reason: "x".repeat(1001) }],
    ["an unknown plan", { ...VALID, plan: "gold" }],
    ["no body", "null"],
    ["a broken body", "{"],
  ])("refuses %s", async (_name, body) => {
    const res = await change(body);
    expect(res.status).toBe(400);
    expect(mockChange).not.toHaveBeenCalled();
  });

  it("refuses an id that isn't one", async () => {
    expect((await change(VALID, "nope")).status).toBe(400);
  });

  it.each([
    ["forbidden", 403],
    ["invalid", 400],
    ["not_found", 404],
    ["unchanged", 409],
    ["unexpected", 500],
  ])("answers %s with %i and emails nobody", async (kind, status) => {
    mockChange.mockResolvedValue({
      ok: false,
      kind,
      error: { message: "boom" },
    });
    expect((await change(VALID)).status).toBe(status);
    await runAfterCallbacks();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
