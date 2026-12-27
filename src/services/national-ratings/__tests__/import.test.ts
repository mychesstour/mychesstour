import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSingle, mockRpc, mockFetchList } = vi.hoisted(() => {
  const mockSingle = vi.fn();
  return {
    mockSingle,
    mockRpc: vi.fn(() => ({ single: mockSingle })),
    mockFetchList: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { rpc: mockRpc },
}));
vi.mock("../mcf", () => ({ fetchMcfRatingList: mockFetchList }));

import { importMcfRatings } from "../import";

const ONE = { id: 220300003, name: "CONTOH SATU", rating: 1500 };
const TWO = { id: 220300007, name: "CONTOH DUA", rating: null };

describe("importMcfRatings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSingle.mockResolvedValue({
      data: { listed: 2, added: 2, rated: 2, dropped: 0 },
      error: null,
    });
    mockFetchList.mockResolvedValue({ players: [ONE, TWO], skipped: 1 });
  });

  it("stores the list under the Malaysian month it ran in", async () => {
    const result = await importMcfRatings("2026-12-31T22:00:00Z");
    expect(mockRpc).toHaveBeenCalledWith("import_national_ratings", {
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
    });
  });

  it("fails when the database refuses the list", async () => {
    mockSingle.mockResolvedValue({
      data: null,
      error: { message: "LIST_TOO_SMALL: 2 players listed, 3670 active" },
    });
    await expect(importMcfRatings("2026-12-27T22:00:00Z")).rejects.toThrow(
      "LIST_TOO_SMALL",
    );
  });
});
