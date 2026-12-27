import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, results, mockPurge, mockCancellation, mockReschedule } =
  vi.hoisted(() => ({
    mockRpc: vi.fn(),
    results: {} as Record<string, { data: unknown; error: unknown }>,
    mockPurge: vi.fn(),
    mockCancellation: vi.fn(),
    mockReschedule: vi.fn(),
  }));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    rpc: mockRpc,
    from: (table: string) => ({
      select: () => ({
        eq: () => ({ single: () => Promise.resolve(results[table]) }),
      }),
    }),
  },
}));
vi.mock("../purge-pages", () => ({ purgeTournamentPages: mockPurge }));
vi.mock("@/services/cancellations/notify", () => ({
  notifyCancellationReviewers: mockCancellation,
}));
vi.mock("@/services/reschedules/notify", () => ({
  notifyRescheduleReviewers: mockReschedule,
}));

import { closeStartedRequests } from "../unreviewed-requests";

const CANCELLATION = {
  kind: "cancellation",
  request_id: 4,
  tournament_id: "t-1",
};
const RESCHEDULE = { kind: "reschedule", request_id: 9, tournament_id: "t-2" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  results.tournaments = {
    data: { name: "KL Open", organization_id: "org-1" },
    error: null,
  };
  results.tournament_reschedule_requests = {
    data: {
      old_start_date: "2027-03-06",
      old_end_date: "2027-03-07",
      new_start_date: "2027-04-10",
      new_end_date: "2027-04-11",
      tournament: {
        name: "Ipoh Open",
        timezone: "Asia/Kuala_Lumpur",
        organization_id: "org-2",
      },
    },
    error: null,
  };
});

describe("closeStartedRequests", () => {
  it("emails each organization once, as for a rejection", async () => {
    mockRpc.mockResolvedValue({
      data: [CANCELLATION, RESCHEDULE],
      error: null,
    });

    await expect(closeStartedRequests()).resolves.toEqual({
      cancellations: 1,
      reschedules: 1,
    });

    expect(mockRpc.mock.calls).toEqual([["close_started_tournament_requests"]]);
    expect(mockPurge.mock.calls).toEqual([["t-1"]]);
    expect(mockCancellation.mock.calls).toEqual([
      [
        "org-1",
        { tournamentName: "KL Open", approved: false, closedAtStart: true },
      ],
    ]);
    expect(mockReschedule.mock.calls).toEqual([
      [
        "org-2",
        {
          tournamentName: "Ipoh Open",
          approved: false,
          closedAtStart: true,
          dates: {
            oldStart: "2027-03-06",
            oldEnd: "2027-03-07",
            newStart: "2027-04-10",
            newEnd: "2027-04-11",
            timeZone: "Asia/Kuala_Lumpur",
          },
        },
      ],
    ]);
  });

  it("carries on with the others when one email can't be prepared", async () => {
    mockRpc.mockResolvedValue({
      data: [CANCELLATION, RESCHEDULE],
      error: null,
    });
    results.tournaments = { data: null, error: { message: "db down" } };

    await closeStartedRequests();

    expect(mockCancellation).not.toHaveBeenCalled();
    expect(mockReschedule).toHaveBeenCalledTimes(1);
  });

  it("throws when the requests can't be closed", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(closeStartedRequests()).rejects.toThrow("db down");
  });
});
