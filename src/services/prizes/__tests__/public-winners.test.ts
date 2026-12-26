import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, results } = vi.hoisted(() => {
  const results: Record<string, { data: unknown; error: unknown }> = {};
  const calls: Record<string, unknown[][]> = {};
  function builder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "or", "not"]) {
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
import { prizeCategory, prizeRow } from "@/test/prizes";

const PRIZES = [
  prizeCategory({
    id: "junior",
    name: "Best Junior",
    sort_order: 1,
    prizes: [
      prizeRow({
        id: "p-junior",
        placement: null,
        cash_cents: null,
        items: ["trophy"],
      }),
    ],
  }),
  prizeCategory({
    prizes: [
      prizeRow({
        id: "p-2nd",
        placement: 2,
        cash_cents: null,
        items: ["medal"],
      }),
      prizeRow({ id: "p-1st", placement: 1, cash_cents: 30000 }),
    ],
  }),
];

const row = (id: string, winner: string | null, first_name: string) => ({
  id,
  winner,
  player: { first_name, last_name: "T" },
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(results)) delete results[k];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadPublicWinners", () => {
  it("lists each prize's winner in display order", async () => {
    results.tournament_prizes = {
      data: [
        row("p-junior", "u3", "Cara"),
        row("p-2nd", "u2", "Ben"),
        row("p-1st", "u1", "Ann"),
        row("p-gone", "u9", "Gone"),
      ],
      error: null,
    };

    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([
      {
        prize_id: "p-1st",
        category: "Open",
        placement: 1,
        cash_cents: 30000,
        winner: { player_id: "u1", name: "Ann T" },
      },
      {
        prize_id: "p-2nd",
        category: "Open",
        placement: 2,
        cash_cents: null,
        winner: { player_id: "u2", name: "Ben T" },
      },
      {
        prize_id: "p-junior",
        category: "Best Junior",
        placement: null,
        cash_cents: null,
        winner: { player_id: "u3", name: "Cara T" },
      },
    ]);
  });

  it("leaves out a winner whose account is soft-deleted", async () => {
    const live = row("p-1st", "u1", "Ann");
    const deleted = row("p-2nd", "u2", "Ben");
    results.tournament_prizes = {
      data: [
        { ...live, player: { ...live.player, account: { deleted_at: null } } },
        {
          ...deleted,
          player: {
            ...deleted.player,
            account: { deleted_at: "2026-12-01T00:00:00Z" },
          },
        },
      ],
      error: null,
    };

    const winners = await loadPublicWinners("t-1", PRIZES);
    expect(winners.map((w) => w.winner.name)).toEqual(["Ann T"]);
  });

  it("leaves out prizes without a winner", async () => {
    results.tournament_prizes = {
      data: [row("p-1st", "u1", "Ann")],
      error: null,
    };
    expect(await loadPublicWinners("t-1", PRIZES)).toHaveLength(1);
  });

  it("reads nothing without prizes", async () => {
    expect(await loadPublicWinners("t-1", [])).toEqual([]);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("shows nothing when a read fails", async () => {
    results.tournament_prizes = { data: null, error: { message: "boom" } };
    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([]);
  });
});
