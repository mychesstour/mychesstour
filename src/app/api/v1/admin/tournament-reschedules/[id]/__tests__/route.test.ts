import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { appIdFor } from "@/test/identity";

const {
  mockGetClaims,
  mockRpc,
  mockAdminRpc,
  loadBuilder,
  mockRevalidateTag,
  mockNotifyPlayers,
  mockNotifyReviewers,
  tasks,
} = vi.hoisted(() => {
  const loadBuilder: Record<string, unknown> & {
    result: { data: unknown; error: unknown };
  } = {
    result: { data: null, error: null },
  };
  for (const m of ["select", "eq", "maybeSingle"]) {
    loadBuilder[m] = vi.fn(() => loadBuilder);
  }
  loadBuilder.then = (onfulfilled: (v: unknown) => unknown) =>
    Promise.resolve(loadBuilder.result).then(onfulfilled);
  return {
    mockGetClaims: vi.fn(),
    mockRpc: vi.fn(),
    mockAdminRpc: vi.fn(),
    loadBuilder,
    mockRevalidateTag: vi.fn(),
    mockNotifyPlayers: vi.fn(),
    mockNotifyReviewers: vi.fn(),
    tasks: [] as (() => unknown)[],
  };
});

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi
    .fn()
    .mockResolvedValue({ getAll: vi.fn().mockReturnValue([]), set: vi.fn() }),
}));
vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockAdminRpc, from: vi.fn(() => loadBuilder) },
}));
vi.mock("next/cache", () => ({ revalidateTag: mockRevalidateTag }));
vi.mock("@/lib/http/after-response", () => ({
  afterResponse: (task: () => unknown) => tasks.push(task),
}));
vi.mock("@/services/reschedules/notify", () => ({
  notifyRescheduledPlayers: mockNotifyPlayers,
  notifyRescheduleReviewers: mockNotifyReviewers,
}));

import { PATCH } from "../route";

const ADMIN_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const REQUEST_ID = 17;
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";

const REQUEST_ROW = {
  reason: "Hall flooded",
  old_start_date: "2027-03-06",
  old_end_date: "2027-03-07",
  new_start_date: "2027-04-10",
  new_end_date: "2027-04-11",
  tournament: {
    id: "cccccccc-0000-0000-0000-000000000001",
    slug: "kl-open",
    name: "KL Open",
    timezone: "Asia/Kuala_Lumpur",
    organization_id: ORG_ID,
  },
};

const DATES = {
  oldStart: "2027-03-06",
  oldEnd: "2027-03-07",
  newStart: "2027-04-10",
  newEnd: "2027-04-11",
  timeZone: "Asia/Kuala_Lumpur",
};

function patch(body: unknown, id = String(REQUEST_ID)) {
  return PATCH(
    new NextRequest(
      `http://localhost/api/v1/admin/tournament-reschedules/${id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id }) },
  );
}

async function runTasks() {
  for (const task of tasks.splice(0)) await task();
}

beforeEach(() => {
  vi.clearAllMocks();
  tasks.length = 0;
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: ADMIN_USER_ID } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  loadBuilder.result = { data: REQUEST_ROW, error: null };
  mockAdminRpc.mockResolvedValue({
    data: {
      id: REQUEST_ID,
      tournament_id: REQUEST_ROW.tournament.id,
      status: "approved",
      choice_deadline: "2027-01-17T04:00:00+00:00",
    },
    error: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("PATCH /api/v1/admin/tournament-reschedules/[id]", () => {
  it("refuses a malformed id", async () => {
    expect((await patch({ action: "approve" }, "nope")).status).toBe(400);
    expect((await patch({ action: "approve" }, "2147483648")).status).toBe(400);
  });

  it("requires a platform admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    expect((await patch({ action: "approve" })).status).toBe(403);
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("validates the body", async () => {
    expect((await patch("{")).status).toBe(400);
    expect((await patch({ action: "maybe" })).status).toBe(400);
    expect((await patch({ action: "reject", review_note: " " })).status).toBe(
      400,
    );
  });

  it("is a 404 for an unknown request", async () => {
    loadBuilder.result = { data: null, error: null };
    expect((await patch({ action: "approve" })).status).toBe(404);
  });

  it("is a 500 when the request can't be loaded", async () => {
    loadBuilder.result = { data: null, error: { message: "boom" } };
    expect((await patch({ action: "approve" })).status).toBe(500);
  });

  it("approves, refreshes the listings and emails players and the organizer", async () => {
    const res = await patch({ action: "approve" });
    expect(res.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith("review_tournament_reschedule", {
      p_request_id: REQUEST_ID,
      p_reviewer_id: appIdFor(ADMIN_USER_ID),
      p_action: "approve",
      p_review_note: null,
    });
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournaments", "max");
    expect(mockRevalidateTag).toHaveBeenCalledWith("tournament:kl-open", "max");

    await runTasks();
    expect(mockNotifyPlayers).toHaveBeenCalledWith(REQUEST_ID, {
      tournamentName: "KL Open",
      dates: DATES,
      choiceDeadline: "2027-01-17T04:00:00+00:00",
      reason: "Hall flooded",
    });
    expect(mockNotifyReviewers).toHaveBeenCalledWith(ORG_ID, {
      tournamentName: "KL Open",
      approved: true,
      dates: DATES,
      choiceDeadline: "2027-01-17T04:00:00+00:00",
      rejectionReason: undefined,
    });
  });

  it("rejects with a reason, telling only the organizer", async () => {
    mockAdminRpc.mockResolvedValue({
      data: {
        id: REQUEST_ID,
        tournament_id: REQUEST_ROW.tournament.id,
        status: "rejected",
      },
      error: null,
    });
    const res = await patch({
      action: "reject",
      review_note: " Too far out ",
    });
    expect(res.status).toBe(200);
    expect(mockAdminRpc).toHaveBeenCalledWith(
      "review_tournament_reschedule",
      expect.objectContaining({
        p_action: "reject",
        p_review_note: "Too far out",
      }),
    );
    expect(mockRevalidateTag).not.toHaveBeenCalled();
    await runTasks();
    expect(mockNotifyPlayers).not.toHaveBeenCalled();
    expect(mockNotifyReviewers).toHaveBeenCalledWith(
      ORG_ID,
      expect.objectContaining({
        approved: false,
        rejectionReason: "Too far out",
        choiceDeadline: null,
      }),
    );
  });

  it("maps the database's refusals", async () => {
    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "x" },
    });
    expect((await patch({ action: "approve" })).status).toBe(404);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_BLOCKED_BY_PAYOUT: a payout is being sent",
      },
    });
    const blocked = await patch({ action: "approve" });
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.code).toBe("PAYOUT_ALREADY_SENT");

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_NOT_ALLOWED: tournament_started",
      },
    });
    const started = await patch({ action: "approve" });
    expect(started.status).toBe(409);
    expect((await started.json()).error.message).toMatch(/already started/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "RESCHEDULE_NOT_ALLOWED: something_new",
      },
    });
    expect(
      (await (await patch({ action: "approve" })).json()).error.message,
    ).toMatch(/can no longer be approved/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "reschedule request x already reviewed",
      },
    });
    expect(
      (await (await patch({ action: "approve" })).json()).error.message,
    ).toMatch(/already been reviewed/);

    mockAdminRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "XX000", message: "boom" },
    });
    expect((await patch({ action: "approve" })).status).toBe(500);
    expect(mockNotifyReviewers).not.toHaveBeenCalled();
  });
});
