import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { appIdFor } from "@/test/identity";
import { resetAfterCallbacks, runAfterCallbacks } from "@/test/after";

const { mockGetClaims, mockRpc, mockSchedule, mockNotify } = vi.hoisted(() => ({
  mockNotify: vi.fn(),
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockSchedule: vi.fn(),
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
  scheduleCommissionChange: mockSchedule,
}));

import { POST } from "../route";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";

const CHANGE = {
  id: 7,
  plan: "standard",
  rate: 7.25,
  min_cents: 200,
  effective_at: "2026-12-07T07:00:00Z",
  created_at: "2026-12-07T07:00:00Z",
  cancelled_at: null,
  scheduled_by: null,
  cancelled_by: null,
};

function schedule(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/v1/admin/commission-changes", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetAfterCallbacks();
  mockNotify.mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T07:00:00Z"));
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN_USER_ID } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockSchedule.mockResolvedValue({ data: CHANGE, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/v1/admin/commission-changes", () => {
  it("requires a signed-in user", async () => {
    mockGetClaims.mockResolvedValue({ data: null, error: null });
    expect(
      (
        await schedule({
          plan: "standard",
          minimum: "2.00",
          rate: 7,
          effective_date: "2026-12-07",
        })
      ).status,
    ).toBe(401);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it("refuses a non-admin with a 403", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect(
      (
        await schedule({
          plan: "standard",
          minimum: "2.00",
          rate: 7,
          effective_date: "2026-12-07",
        })
      ).status,
    ).toBe(403);
    expect(mockRpc).toHaveBeenCalledWith("has_global_permission", {
      p_permission: "platform.commission.schedule",
    });
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it("500s when the permission check fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    expect(
      (
        await schedule({
          plan: "standard",
          minimum: "2.00",
          rate: 7,
          effective_date: "2026-12-07",
        })
      ).status,
    ).toBe(500);
  });

  it.each([
    ["not JSON", "{"],
    [
      "a rate with 3 decimals",
      {
        plan: "standard",
        minimum: "2.00",
        rate: "7.125",
        effective_date: "2026-12-07",
      },
    ],
    [
      "a rate over 100",
      {
        plan: "standard",
        minimum: "2.00",
        rate: 101,
        effective_date: "2026-12-07",
      },
    ],
    ["no plan", { rate: 7, minimum: "2.00", effective_date: "2026-12-07" }],
    [
      "an unknown plan",
      {
        plan: "charity",
        rate: 7,
        minimum: "2.00",
        effective_date: "2026-12-07",
      },
    ],
    ["no minimum", { plan: "standard", rate: 7, effective_date: "2026-12-07" }],
    [
      "a negative minimum",
      {
        plan: "standard",
        rate: 7,
        minimum: "-1",
        effective_date: "2026-12-07",
      },
    ],
    [
      "a minimum above the lowest paid entry",
      {
        plan: "standard",
        rate: 7,
        minimum: "5.01",
        effective_date: "2027-01-07",
      },
    ],
    [
      "a rate of 100",
      {
        plan: "standard",
        rate: 100,
        minimum: "2",
        effective_date: "2026-12-07",
      },
    ],
    ["no date", { plan: "standard", minimum: "2.00", rate: 7 }],
    [
      "an impossible date",
      {
        plan: "standard",
        minimum: "2.00",
        rate: 7,
        effective_date: "2027-02-31",
      },
    ],
    [
      "a date before today",
      {
        plan: "standard",
        minimum: "2.00",
        rate: 7,
        effective_date: "2026-12-06",
      },
    ],
  ])("refuses %s", async (_label, body) => {
    expect((await schedule(body)).status).toBe(400);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it("schedules a change effective at 00:00 Malaysia time, as the admin", async () => {
    const res = await schedule({
      plan: "standard",
      minimum: "2.00",
      rate: "7.25",
      effective_date: "2026-12-07",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: CHANGE });
    expect(mockSchedule).toHaveBeenCalledWith({
      plan: "standard",
      rate: 7.25,
      minCents: 200,
      effectiveAt: "2026-12-07T00:00:00+08:00",
      adminId: appIdFor(ADMIN_USER_ID),
    });
    expect(mockNotify).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotify).toHaveBeenCalledExactlyOnceWith(CHANGE, "scheduled");
  });

  it.each([
    ["forbidden", 403, "FORBIDDEN"],
    ["pending", 409, "CHANGE_PENDING"],
    ["unchanged", 409, "RATE_UNCHANGED"],
    ["too_soon", 409, "INCREASE_TOO_SOON"],
    ["invalid_rate", 400, "VALIDATION_ERROR"],
    ["unexpected", 500, "INTERNAL_ERROR"],
  ])(
    "answers the function's %s refusal with %i",
    async (kind, status, code) => {
      mockSchedule.mockResolvedValue({
        data: null,
        error: { kind, message: "x" },
      });
      const res = await schedule({
        plan: "standard",
        minimum: "2.00",
        rate: 9,
        effective_date: "2027-01-04",
      });
      expect(res.status).toBe(status);
      expect((await res.json()).error.code).toBe(code);
      await runAfterCallbacks();
      expect(mockNotify).not.toHaveBeenCalled();
    },
  );

  it("names the earliest date an increase can take effect", async () => {
    mockSchedule.mockResolvedValue({
      data: null,
      error: { kind: "too_soon", message: "x" },
    });
    const res = await schedule({
      plan: "standard",
      minimum: "2.00",
      rate: 9,
      effective_date: "2027-01-04",
    });
    expect((await res.json()).error.message).toContain("7 Jan 2027");
  });
});
