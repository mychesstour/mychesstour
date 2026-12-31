import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockUnverified, mockSingle, mockImport, mockVerify, mockFetchList } =
  vi.hoisted(() => {
    const mockSingle = vi.fn();
    return {
      mockUnverified: vi.fn(),
      mockSingle,
      mockImport: vi.fn((_args: unknown) => ({ single: mockSingle })),
      mockVerify: vi.fn(),
      mockFetchList: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    range: mockUnverified,
  };
  return {
    supabaseAdmin: {
      from: () => query,
      rpc: (name: string, args: unknown) =>
        name === "import_national_ratings"
          ? mockImport(args)
          : mockVerify(args),
    },
  };
});
vi.mock("../mcf", () => ({ fetchMcfRatingList: mockFetchList }));

import { importMcfRatings } from "../import";

const ONE = { id: 220300003, name: "CONTOH SATU", rating: 1500 };
const TWO = { id: 220300007, name: "CONTOH DUA", rating: null };
const RAN_AT = "2026-12-31T22:00:00Z";

const player = (id: number, first_name: string, last_name: string) => ({
  player_id: `player-${id}`,
  national_rating_id: id,
  player: { first_name, last_name },
});

describe("importMcfRatings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUnverified.mockReset().mockResolvedValue({ data: [], error: null });
    mockVerify.mockResolvedValue({ data: 1, error: null });
    mockSingle.mockResolvedValue({
      data: { listed: 2, added: 2, rated: 2, dropped: 0 },
      error: null,
    });
    mockFetchList.mockResolvedValue({ players: [ONE, TWO], skipped: 1 });
  });

  it("stores the list under the Malaysian month it ran in", async () => {
    const result = await importMcfRatings(RAN_AT);
    expect(mockImport).toHaveBeenCalledWith({
      p_country: "MY",
      p_month: "2027-01-01",
      p_players: [ONE, TWO],
    });
    expect(result).toEqual({
      listed: 2,
      added: 2,
      rated: 2,
      dropped: 0,
      skipped: 1,
      verified: 0,
    });
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("verifies the IDs listed under the player's name, once the list is stored", async () => {
    mockUnverified.mockResolvedValue({
      data: [
        player(ONE.id, "Satu", "Contoh"),
        player(TWO.id, "Orang", "Lain"),
        player(999, "Belum", "Ada"),
      ],
      error: null,
    });
    const result = await importMcfRatings(RAN_AT);
    expect(mockVerify).toHaveBeenCalledExactlyOnceWith({
      p_country: "MY",
      p_claims: [{ player_id: `player-${ONE.id}`, id: ONE.id }],
    });
    expect(mockSingle.mock.invocationCallOrder[0]).toBeLessThan(
      mockVerify.mock.invocationCallOrder[0],
    );
    expect(result.verified).toBe(1);
  });

  it("reads every page of unverified players", async () => {
    mockUnverified
      .mockResolvedValueOnce({
        data: Array.from({ length: 1000 }, (_, i) => player(i + 1, "A", "B")),
        error: null,
      })
      .mockResolvedValueOnce({
        data: [player(TWO.id, "Dua", "Contoh")],
        error: null,
      });
    await importMcfRatings(RAN_AT);
    expect(mockUnverified.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(mockVerify).toHaveBeenCalledWith(
      expect.objectContaining({
        p_claims: [{ player_id: `player-${TWO.id}`, id: TWO.id }],
      }),
    );
  });

  it("fails when the database refuses the list", async () => {
    mockSingle.mockResolvedValue({
      data: null,
      error: { message: "LIST_TOO_SMALL: 2 players listed, 3670 active" },
    });
    await expect(importMcfRatings(RAN_AT)).rejects.toThrow("LIST_TOO_SMALL");
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("fails when the IDs can't be verified", async () => {
    mockUnverified.mockResolvedValue({
      data: null,
      error: { message: "db down" },
    });
    await expect(importMcfRatings(RAN_AT)).rejects.toThrow("db down");
  });
});
