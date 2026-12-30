import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ rpc: mockRpc }),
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

const row = (prize_id: string, player_id: string, first_name: string) => ({
  prize_id,
  player_id,
  first_name,
  last_name: "T",
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadPublicWinners", () => {
  it("lists each prize's winner in display order", async () => {
    mockRpc.mockResolvedValue({
      data: [
        row("p-junior", "u3", "Cara"),
        row("p-2nd", "u2", "Ben"),
        row("p-1st", "u1", "Ann"),
        row("p-gone", "u9", "Gone"),
      ],
      error: null,
    });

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
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith(
      "public_tournament_winners",
      { p_tournament_id: "t-1" },
    );
  });

  it("keeps the prize of a winner who was deleted, or is being deleted, without a name", async () => {
    mockRpc.mockResolvedValue({
      data: [
        row("p-1st", "u1", "Ann"),
        {
          prize_id: "p-2nd",
          player_id: null,
          first_name: null,
          last_name: null,
        },
      ],
      error: null,
    });

    const winners = await loadPublicWinners("t-1", PRIZES);
    expect(winners.map((w) => [w.prize_id, w.winner])).toEqual([
      ["p-1st", { player_id: "u1", name: "Ann T" }],
      ["p-2nd", null],
    ]);
  });

  it("leaves out prizes without a winner to show", async () => {
    mockRpc.mockResolvedValue({
      data: [row("p-1st", "u1", "Ann")],
      error: null,
    });
    expect(await loadPublicWinners("t-1", PRIZES)).toHaveLength(1);
  });

  it("reads nothing without prizes", async () => {
    expect(await loadPublicWinners("t-1", [])).toEqual([]);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("shows nothing when a read fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await loadPublicWinners("t-1", PRIZES)).toEqual([]);
  });
});
