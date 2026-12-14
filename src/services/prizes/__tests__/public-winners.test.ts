import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, results } = vi.hoisted(() => {
  const results: Record<string, { data: unknown; error: unknown }> = {};
  const calls: Record<string, unknown[][]> = {};
  function builder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "or"]) {
      b[m] = vi.fn((...args: unknown[]) => {
        (calls[table] ??= []).push([m, ...args]);
        return b;
      });
    }
    b.then = (onfulfilled: (v: unknown) => unknown) =>
      Promise.resolve(results[table] ?? { data: [], error: null }).then(
        onfulfilled,
      );
    return b;
  }
  return { results, calls, mockFrom: vi.fn((t: string) => builder(t)) };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import { loadPublicWinners } from "../public-winners";
import type { PrizesJson } from "@/lib/tournaments/prize-funding";

const PRIZES: PrizesJson = {
  categories: [
    {
      name: "Open",
      entries: [
        { place: "1st", amount_cents: 30000 },
        { place: "2nd", amount_cents: 0 },
      ],
    },
  ],
  special: [{ name: "Best Junior", amount_cents: 0 }],
  distribution: "platform",
};

const row = (
  category: string,
  place: string | null,
  player_id: string | null,
  first_name: string,
  entered_at: string,
) => ({
  category,
  place,
  player_id,
  entered_at,
  winner: { first_name, last_name: "T" },
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(results)) delete results[k];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadPublicWinners", () => {
  it("merges results and approved awards in the declared order, earliest first", async () => {
    results.tournament_winners = {
      data: [
        row("Best Junior", null, "u3", "Cara", "2026-12-07T02:00:00Z"),
        row("Open", "2nd", "u2", "Ben", "2026-12-07T01:00:00Z"),
      ],
      error: null,
    };
    results.prize_awards = {
      data: [
        row("Open", "1st", "u4", "Dan", "2026-12-07T03:00:00Z"),
        row("Open", "1st", "u1", "Ann", "2026-12-07T00:00:00Z"),
        row("Open", "1st", null, "Gone", "2026-12-07T00:30:00Z"),
      ],
      error: null,
    };

    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([
      {
        key: "Open|1st",
        category: "Open",
        place: "1st",
        amount_cents: 30000,
        winners: [
          { player_id: "u1", name: "Ann T" },
          { player_id: "u4", name: "Dan T" },
        ],
      },
      {
        key: "Open|2nd",
        category: "Open",
        place: "2nd",
        amount_cents: 0,
        winners: [{ player_id: "u2", name: "Ben T" }],
      },
      {
        key: "Best Junior|",
        category: "Best Junior",
        place: null,
        amount_cents: 0,
        winners: [{ player_id: "u3", name: "Cara T" }],
      },
    ]);
  });

  it("shows a platform award once an admin has approved it, not after a failed send, but still once forfeited", async () => {
    await loadPublicWinners("t-1", PRIZES);
    const awards = mockFrom.mock.results[1].value as Record<
      string,
      ReturnType<typeof vi.fn>
    >;
    expect(mockFrom.mock.calls[1][0]).toBe("prize_awards");
    expect(awards.eq).toHaveBeenCalledWith("tournament_id", "t-1");
    expect(awards.eq).toHaveBeenCalledWith("approval", "approved");
    expect(awards.or).toHaveBeenCalledWith(
      "status.neq.failed,forfeited_at.not.is.null",
    );
  });

  it("leaves out results for prizes the tournament no longer declares", async () => {
    results.tournament_winners = {
      data: [row("Rapid", "1st", "u1", "Ann", "2026-12-07T00:00:00Z")],
      error: null,
    };
    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([]);
  });

  it("reads nothing without declared prizes", async () => {
    expect(await loadPublicWinners("t-1", null)).toEqual([]);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("shows nothing when a read fails", async () => {
    results.prize_awards = { data: null, error: { message: "boom" } };
    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([]);
  });
});
