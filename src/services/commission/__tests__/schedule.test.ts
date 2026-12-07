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
    id: "c",
    rate: 8,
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
        id: "future",
        rate: 10,
        effective_at: "2027-03-01T00:00:00+08:00",
      }),
      change({
        id: "cancelled",
        rate: 9,
        effective_at: "2027-01-05T00:00:00+08:00",
        cancelled_at: "2026-12-01T00:00:00Z",
      }),
      change({ id: "now", rate: 7.5, effective_at: "2026-12-01T00:00:00Z" }),
      change({ id: "seed" }),
    ];
    const schedule = summarizeSchedule(changes, NOW);
    expect(schedule.current?.id).toBe("now");
    expect(schedule.pending?.id).toBe("future");
    expect(schedule.history).toBe(changes);
  });

  it("breaks a tie on the effective date by when the change was made", () => {
    const changes = [
      change({
        id: "first",
        rate: 7.5,
        effective_at: NOW.toISOString(),
        created_at: "2026-12-07T06:59:00Z",
      }),
      change({
        id: "second",
        rate: 7,
        effective_at: NOW.toISOString(),
        created_at: "2026-12-07T06:59:30Z",
      }),
    ];
    expect(summarizeSchedule(changes, NOW).current?.id).toBe("second");
  });

  it("has no pending change when nothing is scheduled", () => {
    expect(summarizeSchedule([change({})], NOW).pending).toBeNull();
  });
});

describe("loadCommissionTerms", () => {
  function rows(result: { data: unknown; error: unknown }) {
    const is = vi.fn().mockResolvedValue(result);
    const select = vi.fn(() => ({ is }));
    mockFrom.mockReturnValue({ select });
    return { select, is };
  }

  it("is the rate in effect and the change scheduled after it, without who made them", async () => {
    const { select, is } = rows({
      data: [
        {
          id: "a",
          rate: "8.00",
          effective_at: "2025-12-07T00:00:00Z",
          created_at: "2025-12-07T00:00:00Z",
          cancelled_at: null,
        },
        {
          id: "b",
          rate: "10.00",
          effective_at: "2027-03-01T00:00:00+08:00",
          created_at: "2026-12-01T00:00:00Z",
          cancelled_at: null,
        },
      ],
      error: null,
    });
    expect(await loadCommissionTerms(NOW)).toEqual({
      rate: 8,
      fixed: false,
      next: { rate: 10, effectiveAt: "2027-03-01T00:00:00+08:00" },
    });
    expect(select).toHaveBeenCalledWith(
      "id, rate, effective_at, created_at, cancelled_at",
    );
    expect(is).toHaveBeenCalledWith("cancelled_at", null);
  });

  it("is nothing when the rates can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rows({ data: null, error: { message: "db down" } });
    expect(await loadCommissionTerms(NOW)).toBeNull();
  });
});

describe("loadCommissionSchedule", () => {
  it("reads rates as numbers and names who scheduled and cancelled", async () => {
    mockOrder.mockReturnValueOnce({ order: mockOrder }).mockResolvedValueOnce({
      data: [
        {
          id: "a",
          rate: "9.00",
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
          id: "b",
          rate: 8,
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
    expect(data?.current?.id).toBe("b");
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
        id: "n",
        rate: 7.25,
        effective_at: "2026-12-07T07:00:00Z",
        created_at: "2026-12-07T07:00:00Z",
        cancelled_at: null,
      },
      error: null,
    });
    const result = await scheduleCommissionChange({
      rate: 7.25,
      effectiveAt: "2026-12-07T00:00:00+08:00",
      adminId: "admin",
    });
    expect(mockRpc).toHaveBeenCalledWith("schedule_commission_change", {
      p_rate: 7.25,
      p_effective_at: "2026-12-07T00:00:00+08:00",
      p_admin_id: "admin",
    });
    expect(result.data?.rate).toBe(7.25);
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
      rate: 9,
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
        id: "n",
        rate: 9,
        effective_at: "2027-01-05T00:00:00+08:00",
        created_at: "2026-12-07T07:00:00Z",
        cancelled_at: "2026-12-07T08:00:00Z",
      },
      error: null,
    });
    const result = await cancelCommissionChange({
      changeId: "n",
      adminId: "admin",
    });
    expect(mockRpc).toHaveBeenCalledWith("cancel_commission_change", {
      p_change_id: "n",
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
      changeId: "n",
      adminId: "admin",
    });
    expect(result.error?.kind).toBe(kind);
  });
});
