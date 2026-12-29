import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockMaybeSingle, mockRpc, calls } = vi.hoisted(() => ({
  mockMaybeSingle: vi.fn(),
  mockRpc: vi.fn(),
  calls: [] as [string, unknown[]][],
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => {
    const builder: Record<string, unknown> = { maybeSingle: mockMaybeSingle };
    for (const method of ["from", "select", "eq", "order", "limit"]) {
      builder[method] = (...args: unknown[]) => {
        calls.push([method, args]);
        return builder;
      };
    }
    return builder;
  }),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));

import { changeOrganizationPlan, loadOrganizationPlan } from "../pricing-plan";

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadOrganizationPlan", () => {
  it("is the organization's latest plan", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { plan: "sports_body" },
      error: null,
    });
    expect(await loadOrganizationPlan("org-1")).toBe("sports_body");
    expect(calls).toEqual([
      ["from", ["organization_pricing_plans"]],
      ["select", ["plan"]],
      ["eq", ["organization_id", "org-1"]],
      ["order", ["created_at", { ascending: false }]],
      ["order", ["id", { ascending: false }]],
      ["limit", [1]],
    ]);
  });

  it("is the standard plan when the organization has none or it can't be read", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await loadOrganizationPlan("org-1")).toBe("standard");
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: { message: "db down" },
    });
    expect(await loadOrganizationPlan("org-1")).toBe("standard");
    expect(console.error).toHaveBeenCalled();
  });
});

describe("changeOrganizationPlan", () => {
  const change = () =>
    changeOrganizationPlan({
      adminId: "admin-1",
      organizationId: "org-1",
      plan: "sports_body",
      reason: "Certificate 12/2026",
    });

  it("passes the reason on and returns the previous plan", async () => {
    mockRpc.mockResolvedValue({
      data: { changed: true, previous_plan: "standard" },
      error: null,
    });
    expect(await change()).toEqual({ ok: true, previousPlan: "standard" });
    expect(mockRpc).toHaveBeenCalledWith("set_organization_pricing_plan", {
      p_admin_id: "admin-1",
      p_organization_id: "org-1",
      p_plan: "sports_body",
      p_reason: "Certificate 12/2026",
    });
  });

  it("says when the organization is already on the plan", async () => {
    mockRpc.mockResolvedValue({ data: { changed: false }, error: null });
    expect(await change()).toEqual({ ok: false, kind: "unchanged" });
  });

  it.each([
    ["42501", "forbidden"],
    ["22023", "invalid"],
    ["P0002", "not_found"],
    ["XX000", "unexpected"],
  ])("reads %s as %s", async (code, kind) => {
    mockRpc.mockResolvedValue({ data: null, error: { code, message: "no" } });
    expect(await change()).toMatchObject({ ok: false, kind });
  });
});
