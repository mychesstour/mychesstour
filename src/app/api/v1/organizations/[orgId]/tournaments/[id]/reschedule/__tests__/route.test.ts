import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { builders, mockFrom, mockAuthorize, mockHasPaid } = vi.hoisted(() => {
  function makeBuilder() {
    type Result = { data?: unknown; error?: unknown; count?: number };
    const b: Record<string, unknown> & { result: Result; queue: Result[] } = {
      result: { data: null, error: null },
      queue: [],
    };
    for (const m of ["select", "eq", "insert", "single"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(b.queue.shift() ?? b.result).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }
  const builders = {
    tournaments: makeBuilder(),
    tournament_cancellation_requests: makeBuilder(),
    tournament_reschedule_requests: makeBuilder(),
  };
  return {
    builders,
    mockFrom: vi.fn((table: keyof typeof builders) => builders[table]),
    mockAuthorize: vi.fn(),
    mockHasPaid: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockFrom })),
}));
vi.mock("../../_lib/authorize", () => ({
  authorizeTournamentManager: mockAuthorize,
}));
vi.mock("@/services/payments/paid-registration", () => ({
  hasPaidRegistration: mockHasPaid,
}));

const { mockAlertAdmins } = vi.hoisted(() => ({ mockAlertAdmins: vi.fn() }));
vi.mock("@/services/tournaments/request-alerts", () => ({
  notifyAdminsOfRequest: mockAlertAdmins,
}));

import { runAfterCallbacks } from "@/test/after";
import { POST } from "../route";

const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";
const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";

const VALID = {
  start_date: "2026-09-05",
  end_date: "2026-09-06",
  reason: "Hall flooded",
};

function post(body: unknown) {
  return POST(
    new NextRequest(
      `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}/reschedule`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-15T00:00:00Z"));
  mockAuthorize.mockResolvedValue({ ok: true, userId: USER_ID });
  mockHasPaid.mockResolvedValue({ ok: true, paid: true });
  builders.tournaments.result = {
    data: {
      id: TOUR_ID,
      status: "published",
      start_date: "2026-08-01",
      end_date: "2026-08-02",
      timezone: "Asia/Kuala_Lumpur",
      schedule: [
        {
          title: "Round 1",
          starts_at: "2026-08-01T09:00:00",
          ends_at: "2026-08-01T13:00:00",
        },
        {
          title: "Round 2",
          starts_at: "2026-08-02T09:00:00",
          ends_at: "2026-08-02T13:00:00",
        },
      ],
    },
    error: null,
  };
  builders.tournament_cancellation_requests.result = {
    data: null,
    error: null,
    count: 0,
  };
  builders.tournament_reschedule_requests.result = {
    data: { id: 1, status: "pending" },
    error: null,
  };
  builders.tournament_reschedule_requests.queue = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST .../tournaments/[id]/reschedule", () => {
  it("files a pending request against the current dates", async () => {
    const res = await post(VALID);
    expect(res.status).toBe(201);
    await runAfterCallbacks();
    expect(mockAlertAdmins).toHaveBeenCalledWith(
      "reschedule",
      (await res.clone().json()).data.id,
    );
    expect(builders.tournament_reschedule_requests.insert).toHaveBeenCalledWith(
      {
        tournament_id: TOUR_ID,
        requested_by: USER_ID,
        reason: "Hall flooded",
        old_start_date: "2026-08-01",
        old_end_date: "2026-08-02",
        new_start_date: "2026-09-05",
        new_end_date: "2026-09-06",
      },
    );
  });

  it("refuses fewer days than the schedule needs", async () => {
    const res = await post({ ...VALID, end_date: VALID.start_date });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/schedule has items/i);
    expect(
      builders.tournament_reschedule_requests.insert,
    ).not.toHaveBeenCalled();
  });

  it("refuses a tournament that was already rescheduled once", async () => {
    builders.tournament_reschedule_requests.result = {
      data: null,
      error: null,
      count: 1,
    };
    const res = await post(VALID);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe(
      "This tournament has already been rescheduled once, so it can't be moved again",
    );
    expect(
      builders.tournament_reschedule_requests.insert,
    ).not.toHaveBeenCalled();
  });

  it("passes on the authorization failure", async () => {
    mockAuthorize.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "FORBIDDEN" } },
        { status: 403 },
      ),
    });
    expect((await post(VALID)).status).toBe(403);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("requires a reason", async () => {
    expect((await post({ ...VALID, reason: "  " })).status).toBe(400);
  });

  it("refuses a body that isn't JSON", async () => {
    const res = await POST(
      new NextRequest(
        `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}/reschedule`,
        { method: "POST", body: "{" },
      ),
      { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
    );
    expect(res.status).toBe(400);
  });

  it("is a 404 for a tournament of another organization", async () => {
    builders.tournaments.result = { data: null, error: { code: "PGRST116" } };
    expect((await post(VALID)).status).toBe(404);
  });

  it("is a 500 when the tournament can't be loaded", async () => {
    builders.tournaments.result = {
      data: null,
      error: { code: "XX000", message: "boom" },
    };
    expect((await post(VALID)).status).toBe(500);
  });

  it("refuses a tournament that isn't published", async () => {
    builders.tournaments.result = {
      data: {
        ...((builders.tournaments.result.data as object) ?? {}),
        status: "draft",
      },
      error: null,
    };
    expect((await post(VALID)).status).toBe(409);
  });

  it("refuses a tournament that has started", async () => {
    vi.setSystemTime(new Date("2026-08-01T02:00:00Z"));
    expect((await post(VALID)).status).toBe(409);
  });

  it("sends an unpaid tournament to the edit wizard instead", async () => {
    mockHasPaid.mockResolvedValue({ ok: true, paid: false });
    const res = await post(VALID);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/editing the tournament/);
  });

  it("is a 500 when payments can't be checked", async () => {
    mockHasPaid.mockResolvedValue({ ok: false, error: new Error("boom") });
    expect((await post(VALID)).status).toBe(500);
  });

  it("refuses dates past the six month limit, naming the latest start", async () => {
    const res = await post({
      ...VALID,
      start_date: "2027-02-02",
      end_date: "2027-02-03",
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/2027-02-01/);
  });

  it("refuses unchanged and past dates", async () => {
    expect(
      (
        await post({
          ...VALID,
          start_date: "2026-08-01",
          end_date: "2026-08-02",
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await post({
          ...VALID,
          start_date: "2026-06-15",
          end_date: "2026-06-16",
        })
      ).status,
    ).toBe(422);
  });

  it("refuses while a cancellation is under review", async () => {
    builders.tournament_cancellation_requests.result = {
      data: null,
      error: null,
      count: 1,
    };
    expect((await post(VALID)).status).toBe(409);
    expect(
      builders.tournament_reschedule_requests.insert,
    ).not.toHaveBeenCalled();
  });

  it("is a 500 when pending cancellations can't be counted", async () => {
    builders.tournament_cancellation_requests.result = {
      data: null,
      error: { message: "boom" },
    };
    expect((await post(VALID)).status).toBe(500);
  });

  it("refuses a second pending request", async () => {
    builders.tournament_reschedule_requests.queue = [
      { data: null, error: null, count: 0 },
    ];
    builders.tournament_reschedule_requests.result = {
      data: null,
      error: { code: "23505" },
    };
    const res = await post(VALID);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/already pending/);
  });

  it("is a 500 when the insert fails otherwise", async () => {
    builders.tournament_reschedule_requests.queue = [
      { data: null, error: null, count: 0 },
    ];
    builders.tournament_reschedule_requests.result = {
      data: null,
      error: { code: "XX000" },
    };
    expect((await post(VALID)).status).toBe(500);
  });
});
