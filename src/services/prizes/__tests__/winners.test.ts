import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFrom, result } = vi.hoisted(() => {
  const result: { value: { data: unknown; error: unknown } } = {
    value: { data: [], error: null },
  };
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "not", "order"])
    builder[m] = vi.fn(() => builder);
  builder.then = (onfulfilled: (v: unknown) => unknown) =>
    Promise.resolve(result.value).then(onfulfilled);
  return { result, mockFrom: vi.fn(() => builder) };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import {
  describeWinnerRefusal,
  listTournamentWinners,
  winnerDisplayName,
} from "../winners";

beforeEach(() => {
  vi.clearAllMocks();
  result.value = { data: [], error: null };
});

describe("listTournamentWinners", () => {
  it("reads the tournament's winners with their names", async () => {
    result.value = {
      data: [
        {
          id: "p-1",
          winner: "u1",
          winner_entered_at: "2026-12-07T00:00:00Z",
          player: { first_name: "Aisyah", last_name: "Rahman" },
        },
      ],
      error: null,
    };
    expect(await listTournamentWinners("t-1")).toEqual({
      ok: true,
      winners: [
        {
          prize_id: "p-1",
          player_id: "u1",
          winner_name: "Aisyah Rahman",
          winner_entered_at: "2026-12-07T00:00:00Z",
        },
      ],
    });
    expect(mockFrom).toHaveBeenCalledWith("tournament_prizes");
  });

  it("keeps a prize whose winner was deleted, without a name", async () => {
    result.value = {
      data: [
        {
          id: "p-1",
          winner: null,
          winner_entered_at: "2026-12-07T00:00:00Z",
          player: null,
        },
        { id: "p-2", winner: null, winner_entered_at: null, player: null },
      ],
      error: null,
    };
    expect(await listTournamentWinners("t-1")).toEqual({
      ok: true,
      winners: [
        {
          prize_id: "p-1",
          player_id: null,
          winner_name: null,
          winner_entered_at: "2026-12-07T00:00:00Z",
        },
      ],
    });
  });

  it("passes a database error on", async () => {
    result.value = { data: null, error: { message: "boom" } };
    expect(await listTournamentWinners("t-1")).toEqual({
      ok: false,
      error: { message: "boom" },
    });
  });
});

describe("winnerDisplayName", () => {
  it("joins the names the starting rank shows", () => {
    expect(winnerDisplayName({ first_name: "Wei Jie", last_name: "Tan" })).toBe(
      "Wei Jie Tan",
    );
    expect(winnerDisplayName({ first_name: "Aisyah", last_name: null })).toBe(
      "Aisyah",
    );
    expect(winnerDisplayName(null)).toBe("Player");
  });
});

describe("describeWinnerRefusal", () => {
  it("explains each refusal", () => {
    expect(
      describeWinnerRefusal("TOURNAMENT_WINNER_NOT_ALLOWED: results_final"),
    ).toBe("The results are final. Contact support if one of them is wrong.");
    expect(
      describeWinnerRefusal(
        "TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_registered",
      ),
    ).toBe("The winner must be a confirmed participant of this tournament.");
    expect(
      describeWinnerRefusal(
        "TOURNAMENT_WINNER_NOT_ALLOWED: winner_charged_back",
      ),
    ).toMatch(/charged back, so they aren't eligible/);
    expect(
      describeWinnerRefusal("TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_oku"),
    ).toBe(
      "This is an OKU prize, and this player doesn't have an approved OKU card.",
    );
    expect(
      describeWinnerRefusal("TOURNAMENT_WINNER_NOT_ALLOWED: something_new"),
    ).toBe("This winner can't be entered now.");
  });

  it("ignores anything else", () => {
    expect(
      describeWinnerRefusal("PRIZE_AWARD_NOT_ALLOWED: results_final"),
    ).toBeNull();
    expect(describeWinnerRefusal("boom")).toBeNull();
    expect(describeWinnerRefusal(null)).toBeNull();
  });
});
