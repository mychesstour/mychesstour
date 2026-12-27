import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRange, mockSingle, mockRpc, mockFetchList } = vi.hoisted(() => {
  const mockSingle = vi.fn();
  return {
    mockRange: vi.fn(),
    mockSingle,
    mockRpc: vi.fn(() => ({ single: mockSingle })),
    mockFetchList: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({ order: () => ({ range: mockRange }) }),
      }),
    }),
    rpc: mockRpc,
  },
}));
vi.mock("../mcf", () => ({ fetchMcfRatingList: mockFetchList }));

import { importMcfRatings, nationalIdHash } from "../import";

const ONE = { id: 220300003, name: "CONTOH SATU", rating: 1500 };
const TWO = { id: 220300007, name: "CONTOH DUA", rating: null };

describe("importMcfRatings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRange.mockResolvedValue({ data: [], error: null });
    mockSingle.mockResolvedValue({
      data: { listed: 2, added: 2, rated: 2, dropped: 0 },
      error: null,
    });
    mockFetchList.mockResolvedValue({ players: [ONE, TWO], skipped: 1 });
  });
  afterEach(() => vi.unstubAllEnvs());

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
      removed: 0,
    });
  });

  it("doesn't bring back a record deleted with its account", async () => {
    vi.stubEnv("IDENTITY_HASH_KEY", "test-identity-hash-key");
    mockRange.mockResolvedValue({
      data: [{ id_hash: nationalIdHash("MY", ONE.id) }],
      error: null,
    });
    const result = await importMcfRatings("2026-12-27T22:00:00Z");
    expect(mockRpc).toHaveBeenCalledWith(
      "import_national_ratings",
      expect.objectContaining({ p_players: [TWO] }),
    );
    expect(result.removed).toBe(1);
  });

  it("reads every page of removed players", async () => {
    vi.stubEnv("IDENTITY_HASH_KEY", "test-identity-hash-key");
    const page = Array.from({ length: 1000 }, (_, i) => ({
      id_hash: nationalIdHash("MY", i + 1),
    }));
    mockRange
      .mockResolvedValueOnce({ data: page, error: null })
      .mockResolvedValueOnce({
        data: [{ id_hash: nationalIdHash("MY", TWO.id) }],
        error: null,
      });
    await importMcfRatings("2026-12-27T22:00:00Z");
    expect(mockRange.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(mockRpc).toHaveBeenCalledWith(
      "import_national_ratings",
      expect.objectContaining({ p_players: [ONE] }),
    );
  });

  it("stops when it can't tell who was removed", async () => {
    vi.stubEnv("IDENTITY_HASH_KEY", "");
    mockRange.mockResolvedValue({ data: [{ id_hash: "ab" }], error: null });
    await expect(importMcfRatings("2026-12-27T22:00:00Z")).rejects.toThrow(
      "IDENTITY_HASH_KEY",
    );
    mockRange.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(importMcfRatings("2026-12-27T22:00:00Z")).rejects.toThrow(
      "db down",
    );
    expect(mockRpc).not.toHaveBeenCalled();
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

describe("nationalIdHash", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("depends on the country, the ID and the secret", () => {
    vi.stubEnv("IDENTITY_HASH_KEY", "one");
    const hash = nationalIdHash("MY", 1);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(nationalIdHash("SG", 1)).not.toBe(hash);
    expect(nationalIdHash("MY", 2)).not.toBe(hash);
    vi.stubEnv("IDENTITY_HASH_KEY", "two");
    expect(nationalIdHash("MY", 1)).not.toBe(hash);
  });
});
