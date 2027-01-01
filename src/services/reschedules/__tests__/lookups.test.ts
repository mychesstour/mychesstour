import { beforeEach, describe, expect, it, vi } from "vitest";

const { builder, mockChargedBack } = vi.hoisted(() => {
  const builder: Record<string, unknown> & {
    result: { data: unknown; error: unknown };
  } = {
    result: { data: null, error: null },
  };
  for (const m of ["select", "eq", "in", "order"])
    builder[m] = vi.fn(() => builder);
  builder.then = (onfulfilled: (v: unknown) => unknown) =>
    Promise.resolve(builder.result).then(onfulfilled);
  return { builder, mockChargedBack: vi.fn() };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: vi.fn(() => builder) },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: vi.fn(() => builder) })),
}));

vi.mock("@/services/registrations/charged-back", () => ({
  loadChargedBackIds: mockChargedBack,
}));

import { loadManageReschedule } from "../manage";
import { reschedulesFor } from "../registrations";

const DATES = {
  old_start_date: "2027-03-06",
  old_end_date: "2027-03-07",
  new_start_date: "2027-04-10",
  new_end_date: "2027-04-11",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockChargedBack.mockResolvedValue({
    ids: new Set(["disputed"]),
    error: null,
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("loadManageReschedule", () => {
  it("is empty when nothing was requested", async () => {
    builder.result = { data: [], error: null };
    expect(await loadManageReschedule("t1")).toEqual({
      data: { pending: null, approved: null },
    });
  });

  const answer = (id: string, choice: string | null, cents = 5000) => ({
    choice,
    registration: { id, payment: { gross_amount_cents: cents, refunds: [] } },
  });

  it("reports the pending request and counts the latest approved one's answers, leaving out players with no choice to make", async () => {
    builder.result = {
      data: [
        {
          status: "pending",
          ...DATES,
          new_start_date: "2027-05-01",
          new_end_date: "2027-05-02",
          choice_deadline: null,
          choices: [],
        },
        {
          status: "approved",
          ...DATES,
          choice_deadline: "2027-01-17T04:00:00Z",
          choices: [
            answer("r1", "keep"),
            answer("r2", "refund"),
            answer("r3", "refund"),
            answer("r4", null),
            answer("free", null, 0),
            answer("disputed", null),
          ],
        },
      ],
      error: null,
    };
    expect(await loadManageReschedule("t1")).toEqual({
      data: {
        pending: { new_start_date: "2027-05-01", new_end_date: "2027-05-02" },
        approved: {
          ...DATES,
          choice_deadline: "2027-01-17T04:00:00Z",
          kept: 1,
          refunded: 2,
          waiting: 1,
        },
      },
    });
  });

  it("passes the error on", async () => {
    builder.result = { data: null, error: { message: "boom" } };
    expect(await loadManageReschedule("t1")).toEqual({
      error: { message: "boom" },
    });
  });
});

describe("reschedulesFor", () => {
  const now = new Date("2027-01-12T00:00:00Z");
  const rows = [
    { id: "r1", status: "confirmed", tournamentStatus: "published" },
    { id: "r2", status: "withdrawn", tournamentStatus: "published" },
    { id: "r3", status: "confirmed", tournamentStatus: "cancelled" },
  ];

  it("asks nothing when there are no registrations", async () => {
    expect(await reschedulesFor([], now)).toEqual(new Map());
    expect(builder.select).not.toHaveBeenCalled();
  });

  it("keeps the latest approved move per registration and says whether it can still be answered", async () => {
    builder.result = {
      data: [
        {
          registration_id: "r1",
          choice: "keep",
          request: {
            status: "approved",
            ...DATES,
            old_start_date: "2027-02-01",
            choice_deadline: "2026-12-20T00:00:00Z",
            reviewed_at: "2026-12-13T00:00:00Z",
          },
        },
        {
          registration_id: "r1",
          choice: null,
          request: {
            status: "approved",
            ...DATES,
            choice_deadline: "2027-01-17T04:00:00Z",
            reviewed_at: "2027-01-10T04:00:00Z",
          },
        },
        {
          registration_id: "r2",
          choice: "refund",
          request: {
            status: "approved",
            ...DATES,
            choice_deadline: "2027-01-17T04:00:00Z",
            reviewed_at: "2027-01-10T04:00:00Z",
          },
        },
        {
          registration_id: "r3",
          choice: null,
          request: {
            status: "approved",
            ...DATES,
            choice_deadline: "2027-01-17T04:00:00Z",
            reviewed_at: "2027-01-10T04:00:00Z",
          },
        },
        {
          registration_id: "r4",
          choice: null,
          request: {
            status: "approved",
            ...DATES,
            choice_deadline: null,
            reviewed_at: null,
          },
        },
      ],
      error: null,
    };
    const result = await reschedulesFor(rows, now);
    expect(result.get("r1")).toEqual({
      ...DATES,
      choice_deadline: "2027-01-17T04:00:00Z",
      choice: null,
      open: true,
    });
    expect(result.get("r2")?.open).toBe(false);
    expect(result.get("r3")?.open).toBe(false);
    expect(result.has("r4")).toBe(false);
    expect(
      (await reschedulesFor(rows, new Date("2027-01-18T00:00:00Z"))).get("r1")
        ?.open,
    ).toBe(false);
  });

  it("carries on without reschedule details when the lookup fails", async () => {
    builder.result = { data: null, error: { message: "boom" } };
    expect(await reschedulesFor(rows, now)).toEqual(new Map());
    expect(console.warn).toHaveBeenCalled();
  });
});
