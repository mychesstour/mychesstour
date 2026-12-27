import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockFrom, mockOrder } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockOrder: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc, from: mockFrom },
}));

import {
  cancelCommissionChange,
  loadCommissionSchedule,
  loadCommissionTerms,
  scheduleCommissionChange,
  summarizeSchedule,
  type CommissionChange,
} from "../schedule";

const NOW = new Date("2026-12-07T07:00:00Z");

function change(overrides: Partial<CommissionChange>): CommissionChange {
  return {
    id: 1,
    plan: "standard",
    rate: 8,
    min_cents: 200,
    effective_at: "2025-12-07T00:00:00Z",
    created_at: "2025-12-07T00:00:00Z",
    cancelled_at: null,
    scheduled_by: null,
    cancelled_by: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockOrder.mockReturnValue({ order: mockOrder });
  mockFrom.mockReturnValue({ select: () => ({ order: mockOrder }) });
});

describe("summarizeSchedule", () => {
  it("picks the latest change in effect and the next pending one, skipping cancelled", () => {
    const changes = [
      change({
        id: 10,
        rate: 10,
        effective_at: "2027-03-01T00:00:00+08:00",
      }),
      change({
        id: 11,
        rate: 9,
        effective_at: "2027-01-05T00:00:00+08:00",
        cancelled_at: "2026-12-01T00:00:00Z",
      }),
      change({ id: 12, rate: 7.5, effective_at: "2026-12-01T00:00:00Z" }),
      change({ id: 13 }),
    ];
    const schedule = summarizeSchedule(changes, NOW);
    expect(schedule.plans[0]).toMatchObject({ plan: "standard" });
    expect(schedule.plans[0].current?.id).toBe(12);
    expect(schedule.plans[0].pending?.id).toBe(10);
    expect(schedule.history).toBe(changes);
  });

  it("keeps each plan's schedule apart", () => {
    const changes = [
      change({ id: 1 }),
      change({ id: 2, plan: "sports_body", rate: 5 }),
      change({
        id: 3,
        plan: "sports_body",
        rate: 4,
        effective_at: "2027-03-01T00:00:00+08:00",
      }),
    ];
    const [standard, sportsBody] = summarizeSchedule(changes, NOW).plans;
    expect(standard).toMatchObject({ plan: "standard", pending: null });
    expect(standard.current?.id).toBe(1);
    expect(sportsBody.plan).toBe("sports_body");
    expect(sportsBody.current?.id).toBe(2);
    expect(sportsBody.pending?.id).toBe(3);
  });

  it("breaks a tie on the effective date by when the change was made", () => {
    const changes = [
      change({
        id: 14,
        rate: 7.5,
        effective_at: NOW.toISOString(),
        created_at: "2026-12-07T06:59:00Z",
      }),
      change({
        id: 15,
        rate: 7,
        effective_at: NOW.toISOString(),
        created_at: "2026-12-07T06:59:30Z",
      }),
    ];
    expect(summarizeSchedule(changes, NOW).plans[0].current?.id).toBe(15);
  });

  it("has no pending change when nothing is scheduled", () => {
    expect(summarizeSchedule([change({})], NOW).plans[0].pending).toBeNull();
  });
});

describe("loadCommissionTerms", () => {
  function rows(result: { data: unknown; error: unknown }) {
    const is = vi.fn().mockResolvedValue(result);
    const eq = vi.fn(() => ({ is }));
    const select = vi.fn(() => ({ eq }));
    mockFrom.mockReturnValue({ select });
    return { select, eq, is };
  }

  it("is the rate in effect and the change scheduled after it, without who made them", async () => {
    const { select, eq, is } = rows({
      data: [
        {
          id: 1,
          plan: "sports_body",
          rate: "5.00",
          min_cents: 200,
          effective_at: "2025-12-07T00:00:00Z",
          created_at: "2025-12-07T00:00:00Z",
          cancelled_at: null,
        },
        {
          id: 2,
          plan: "sports_body",
          rate: "5.00",
          min_cents: 300,
          effective_at: "2027-03-01T00:00:00+08:00",
          created_at: "2026-12-01T00:00:00Z",
          cancelled_at: null,
        },
      ],
      error: null,
    });
    expect(await loadCommissionTerms("sports_body", NOW)).toEqual({
      rate: 5,
      minCents: 200,
      fixed: false,
      next: {
        rate: 5,
        minCents: 300,
        effectiveAt: "2027-03-01T00:00:00+08:00",
      },
    });
    expect(select).toHaveBeenCalledWith(
      "id, plan, rate, min_cents, effective_at, created_at, cancelled_at",
    );
    expect(eq).toHaveBeenCalledWith("plan", "sports_body");
    expect(is).toHaveBeenCalledWith("cancelled_at", null);
  });

  it("is nothing when the rates can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows({ data: null, error: { message: "db down" } });
    expect(await loadCommissionTerms("standard", NOW)).toBeNull();
  });
});

describe("loadCommissionSchedule", () => {
  it("reads rates as numbers and names who scheduled and cancelled", async () => {
    mockOrder.mockReturnValueOnce({ order: mockOrder }).mockResolvedValueOnce({
      data: [
        {
          id: 2,
          plan: "standard",
          rate: "9.00",
          min_cents: 200,
          effective_at: "2027-01-05T00:00:00+08:00",
          created_at: "2026-12-01T00:00:00Z",
          cancelled_at: "2026-12-02T00:00:00Z",
          creator: {
            first_name: "Aisyah",
            last_name: "Rahman",
            email: "a@example.com",
          },
          canceller: {
            first_name: null,
            last_name: null,
            email: "b@example.com",
          },
        },
        {
          id: 1,
          plan: "standard",
          rate: 8,
          min_cents: 200,
          effective_at: "2025-12-07T00:00:00Z",
          created_at: "2025-12-07T00:00:00Z",
          cancelled_at: null,
          creator: null,
          canceller: null,
        },
      ],
      error: null,
    });
    const { data, error } = await loadCommissionSchedule(NOW);
    expect(error).toBeNull();
    expect(mockFrom).toHaveBeenCalledWith("commission_rates");
    expect(data?.plans[0].current?.id).toBe(1);
    expect(data?.history[0]).toMatchObject({
      rate: 9,
      scheduled_by: "Aisyah Rahman",
      cancelled_by: "b@example.com",
    });
    expect(data?.history[1].scheduled_by).toBeNull();
  });

  it("passes a read error through", async () => {
    mockOrder.mockReturnValueOnce({ order: mockOrder }).mockResolvedValueOnce({
      data: null,
      error: { message: "db down" },
    });
    expect(await loadCommissionSchedule(NOW)).toEqual({
      data: null,
      error: { message: "db down" },
    });
  });
});

describe("scheduleCommissionChange", () => {
  it("calls the database function with the admin", async () => {
    mockRpc.mockResolvedValue({
      data: {
        id: 3,
        plan: "standard",
        rate: 7.25,
        min_cents: 150,
        effective_at: "2026-12-07T07:00:00Z",
        created_at: "2026-12-07T07:00:00Z",
        cancelled_at: null,
      },
      error: null,
    });
    const result = await scheduleCommissionChange({
      plan: "standard",
      rate: 7.25,
      minCents: 150,
      effectiveAt: "2026-12-07T00:00:00+08:00",
      adminId: "admin",
    });
    expect(mockRpc).toHaveBeenCalledWith("schedule_commission_change", {
      p_plan: "standard",
      p_rate: 7.25,
      p_min_cents: 150,
      p_effective_at: "2026-12-07T00:00:00+08:00",
      p_admin_id: "admin",
    });
    expect(result.data).toMatchObject({ rate: 7.25, min_cents: 150 });
  });

  it.each([
    ["COMMISSION_FORBIDDEN: only a platform admin", "forbidden"],
    ["INVALID_COMMISSION_RATE: the rate must be", "invalid_rate"],
    ["COMMISSION_CHANGE_PENDING: a change to 9.00", "pending"],
    ["COMMISSION_RATE_UNCHANGED: the commission is already 8.00", "unchanged"],
    ["COMMISSION_INCREASE_TOO_SOON: an increase from", "too_soon"],
    ["something else", "unexpected"],
  ])("maps %s to %s", async (message, kind) => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message },
    });
    const result = await scheduleCommissionChange({
      plan: "standard",
      rate: 9,
      minCents: 200,
      effectiveAt: "2027-01-05T00:00:00+08:00",
      adminId: "admin",
    });
    expect(result.error).toEqual({ kind, message });
  });
});

describe("cancelCommissionChange", () => {
  it("calls the database function with the admin", async () => {
    mockRpc.mockResolvedValue({
      data: {
        id: 4,
        plan: "standard",
        rate: 9,
        min_cents: 200,
        effective_at: "2027-01-05T00:00:00+08:00",
        created_at: "2026-12-07T07:00:00Z",
        cancelled_at: "2026-12-07T08:00:00Z",
      },
      error: null,
    });
    const result = await cancelCommissionChange({
      changeId: 4,
      adminId: "admin",
    });
    expect(mockRpc).toHaveBeenCalledWith("cancel_commission_change", {
      p_change_id: 4,
      p_admin_id: "admin",
    });
    expect(result.data?.cancelled_at).toBe("2026-12-07T08:00:00Z");
  });

  it.each([
    [{ code: "P0002", message: "commission change x not found" }, "not_found"],
    [
      {
        code: "P0001",
        message: "COMMISSION_CHANGE_ALREADY_CANCELLED: the change",
      },
      "already_cancelled",
    ],
    [
      { code: "P0001", message: "COMMISSION_CHANGE_IN_EFFECT: the change" },
      "in_effect",
    ],
  ])("maps %o to %s", async (error, kind) => {
    mockRpc.mockResolvedValue({ data: null, error });
    const result = await cancelCommissionChange({
      changeId: 4,
      adminId: "admin",
    });
    expect(result.error?.kind).toBe(kind);
  });
});
