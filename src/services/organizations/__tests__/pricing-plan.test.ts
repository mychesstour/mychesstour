import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockMaybeSingle, calls } = vi.hoisted(() => ({
  mockMaybeSingle: vi.fn(),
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

import { loadOrganizationPlan } from "../pricing-plan";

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
