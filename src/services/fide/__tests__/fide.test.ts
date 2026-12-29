import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockUpsert, mockUpdate, mockUpdated, mockFrom } = vi.hoisted(() => {
  const mockUpsert = vi.fn();
  const mockUpdated = vi.fn();
  const query = { eq: () => query, select: mockUpdated };
  const mockUpdate = vi.fn(() => query);
  return {
    mockUpsert,
    mockUpdate,
    mockUpdated,
    mockFrom: vi.fn(() => ({ upsert: mockUpsert, update: mockUpdate })),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import { matchesFideName, matchesNationalName } from "@/lib/fide/name";
import {
  fetchFidePlayer,
  saveUnlistedFidePlayer,
  syncFidePlayer,
  userAgent,
  type FideIdHolder,
  type LichessFidePlayer,
} from "../fide";

const UNTITLED: LichessFidePlayer = {
  id: 2309114,
  name: "Magnusdottir, Veronika Steinunn",
  federation: "ISL",
  year: 1998,
  standard: 1711,
  rapid: 1708,
  blitz: 1708,
  gender: "F",
};

const TITLED: LichessFidePlayer = {
  id: 1503014,
  name: "Carlsen, Magnus",
  federation: "NOR",
  year: 1990,
  title: "GM",
  standard: 2823,
  rapid: 2801,
  blitz: 2860,
  gender: "M",
};

const BLITZ_ONLY: LichessFidePlayer = {
  id: 5702100,
  name: "Moy, Chee Ban",
  federation: "MAS",
  year: null,
  blitz: 1469,
};

function okResponse(body: unknown) {
  return { status: 200, ok: true, json: async () => body };
}

describe("matchesNationalName", () => {
  it.each([
    ["Contoh Bin", "Satu", "CONTOH SATU"],
    ["Contoh", "Binti Satu", "CONTOH BINTI SATU"],
    ["Contoh", "a/l Satu", "CONTOH A/L SATU"],
    ["Contoh A/P", "Satu", "CONTOH SATU"],
    ["Contoh", "Anak Satu", "Contoh Satu Dua"],
  ])("matches %s %s against %s", (first, last, listed) => {
    expect(matchesNationalName(first, last, listed)).toBe(true);
  });

  it("refuses another player's name", () => {
    expect(matchesNationalName("Contoh", "Bin Satu", "CONTOH BIN DUA")).toBe(
      false,
    );
  });

  it("keeps connecting words that are part of a longer name", () => {
    expect(matchesNationalName("Robin", "Binod", "SATU DUA")).toBe(false);
    expect(matchesNationalName("Robin", "Binod", "BINOD ROBIN")).toBe(true);
  });

  it("refuses a name that is only connecting words", () => {
    expect(matchesNationalName("Bin", "Binti", "CONTOH SATU")).toBe(false);
  });
});

describe("matchesFideName", () => {
  it("matches exact first/last against FIDE 'Last, First'", () => {
    expect(matchesFideName("Magnus", "Carlsen", "Carlsen, Magnus")).toBe(true);
  });
  it("is tolerant of diacritics and extra middle names", () => {
    expect(matchesFideName("Jozsef", "Palko", "Palkó, József Gábor")).toBe(true);
  });
  it("is tolerant of ordering", () => {
    expect(matchesFideName("Carlsen", "Magnus", "Carlsen, Magnus")).toBe(true);
  });
  it("rejects a genuine mismatch", () => {
    expect(matchesFideName("Alice", "Smith", "Carlsen, Magnus")).toBe(false);
  });
  it("rejects when a stored token is absent from the FIDE name", () => {
    expect(matchesFideName("Magnus", "Nakamura", "Carlsen, Magnus")).toBe(false);
  });
});

describe("userAgent", () => {
  it("names the release, without the tag's leading v", () => {
    expect(userAgent("v0.11.0-alpha")).toBe(
      "MyChessTour/0.11.0-alpha (+https://mychesstour.com)",
    );
  });

  it("is dev on a build without a release version", () => {
    expect(userAgent("")).toBe("MyChessTour/dev (+https://mychesstour.com)");
    expect(userAgent(undefined)).toBe(
      "MyChessTour/dev (+https://mychesstour.com)",
    );
  });
});

describe("fetchFidePlayer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("identifies itself to Lichess by the app's release", async () => {
    vi.stubEnv("APP_VERSION", "v0.12.0-alpha");
    const fetchSpy = vi.fn().mockResolvedValue(okResponse(UNTITLED));
    vi.stubGlobal("fetch", fetchSpy);
    await fetchFidePlayer(2309114);
    expect(fetchSpy.mock.calls[0][1].headers["User-Agent"]).toBe(
      "MyChessTour/0.12.0-alpha (+https://mychesstour.com)",
    );
  });

  it("asks the Lichess FIDE player API for the ID", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(okResponse(UNTITLED));
    vi.stubGlobal("fetch", fetchSpy);
    await fetchFidePlayer(2309114);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://lichess.org/api/fide/player/2309114",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("maps an untitled player's name and ratings", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(UNTITLED)));
    expect(await fetchFidePlayer(2309114)).toEqual({
      name: "Magnusdottir, Veronika Steinunn",
      federation: "ISL",
      status: "active",
      standard: 1711,
      rapid: 1708,
      blitz: 1708,
      title: null,
    });
  });

  it("maps a FIDE title onto the chess_title enum", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    expect(await fetchFidePlayer(1503014)).toEqual({
      name: "Carlsen, Magnus",
      federation: "NOR",
      status: "active",
      standard: 2823,
      rapid: 2801,
      blitz: 2860,
      title: "GM",
    });
  });

  it("reads Lichess's inactive flag as the inactive status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okResponse({ ...TITLED, inactive: 1 })),
    );
    expect((await fetchFidePlayer(1503014))?.status).toBe("inactive");
  });

  it("maps categories Lichess leaves out to null", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(BLITZ_ONLY)));
    expect(await fetchFidePlayer(5702100)).toEqual({
      name: "Moy, Chee Ban",
      federation: "MAS",
      status: "active",
      standard: null,
      rapid: null,
      blitz: 1469,
      title: null,
    });
  });

  it.each([
    ["FID", "FID"],
    ["", null],
    ["Norway", null],
    [undefined, null],
  ])("reads the federation %j as %j", async (listed, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okResponse({ ...TITLED, federation: listed })),
    );
    expect((await fetchFidePlayer(1503014))?.federation).toBe(expected);
  });

  it("ignores a title outside the chess_title enum", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okResponse({ ...UNTITLED, title: "LM" })),
    );
    expect((await fetchFidePlayer(2309114))?.title).toBeNull();
  });

  it("returns null on HTTP 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 404, ok: false }),
    );
    expect(await fetchFidePlayer(1)).toBeNull();
  });

  it("returns null when the name is blank", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okResponse({ ...UNTITLED, name: "  " })),
    );
    expect(await fetchFidePlayer(2309114)).toBeNull();
  });

  it("throws on a body that isn't a player", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(null)));
    await expect(fetchFidePlayer(2309114)).rejects.toThrow(/unexpected body/);
  });

  it("throws on an unexpected non-2xx response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 429, ok: false }),
    );
    await expect(fetchFidePlayer(1503014)).rejects.toThrow(/HTTP 429/);
  });

  it("throws when the network request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network down")),
    );
    await expect(fetchFidePlayer(1503014)).rejects.toThrow("network down");
  });

  it("rejects an out-of-range / non-integer id without hitting the network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const bad of [0, -1, 1.5, 2147483648, NaN]) {
      await expect(fetchFidePlayer(bad)).rejects.toThrow(/Invalid FIDE ID/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

const holder = (
  fide_id: number,
  overrides: Partial<FideIdHolder> = {},
): FideIdHolder => ({
  id: "player-1",
  first_name: "Magnus",
  last_name: "Carlsen",
  fide_id,
  fide_rating_verified: true,
  ...overrides,
});

describe("syncFidePlayer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpsert.mockResolvedValue({ error: null });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("stores FIDE's record with its name and title, and the month's ratings", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    const result = await syncFidePlayer(holder(1503014), "2026-07-31T17:00:00.000Z");
    expect(result).toBe("updated");
    expect(mockFrom).toHaveBeenNthCalledWith(1, "fide_players");
    expect(mockUpsert).toHaveBeenNthCalledWith(
      1,
      {
        id: 1503014,
        name: "Carlsen, Magnus",
        federation: "NOR",
        title: "GM",
        status: "active",
      },
      { onConflict: "id" },
    );
    expect(mockFrom).toHaveBeenNthCalledWith(2, "fide_ratings");
    expect(mockUpsert).toHaveBeenNthCalledWith(
      2,
      {
        id: 1503014,
        month: "2026-08-01",
        standard: 2823,
        rapid: 2801,
        blitz: 2860,
      },
      { onConflict: "id,month" },
    );
    expect(mockFrom).not.toHaveBeenCalledWith("players");
  });

  it("stores no title when FIDE reports none", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(UNTITLED)));
    await syncFidePlayer(holder(2309114), "2026-07-02T00:00:00.000Z");
    expect(mockUpsert.mock.calls[0][0].title).toBeNull();
    expect(mockUpsert.mock.calls[1][0]).not.toHaveProperty("title");
  });

  it("returns 'not_found' and writes nothing for an unknown ID", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 404, ok: false }),
    );
    const result = await syncFidePlayer(holder(99999999), "2026-07-02T00:00:00.000Z");
    expect(result).toBe("not_found");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("returns 'failed' when FIDE is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    const result = await syncFidePlayer(holder(1), "2026-07-02T00:00:00.000Z");
    expect(result).toBe("failed");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("writes no rating month when FIDE's record can't be saved", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    mockUpsert.mockResolvedValueOnce({ error: { message: "db down" } });
    const result = await syncFidePlayer(holder(1503014), "2026-07-02T00:00:00.000Z");
    expect(result).toBe("failed");
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockFrom).not.toHaveBeenCalledWith("fide_ratings");
  });

  it("returns 'failed' when the rating write errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    mockUpsert.mockResolvedValue({ error: { message: "db down" } });
    const result = await syncFidePlayer(holder(1503014), "2026-07-02T00:00:00.000Z");
    expect(result).toBe("failed");
  });

  it("verifies an unverified ID FIDE now lists under the player's name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    mockUpdated.mockResolvedValue({ data: [{ id: "player-1" }], error: null });
    const result = await syncFidePlayer(
      holder(1503014, { fide_rating_verified: false }),
      "2026-07-02T00:00:00.000Z",
    );
    expect(result).toBe("verified");
    expect(mockUpsert).toHaveBeenCalledTimes(2);
    expect(mockUpdate).toHaveBeenCalledExactlyOnceWith({
      fide_rating_verified: true,
    });
  });

  it("leaves an ID listed under another name unverified", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    const result = await syncFidePlayer(
      holder(1503014, { first_name: "Aina", fide_rating_verified: false }),
      "2026-07-02T00:00:00.000Z",
    );
    expect(result).toBe("updated");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["another player has verified", null, { code: "23505" }, "updated"],
    ["the player has changed since", [], null, "updated"],
    ["can't be written", null, { code: "57014", message: "slow" }, "failed"],
  ])("doesn't count an ID %s as verified", async (_, data, error, expected) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse(TITLED)));
    mockUpdated.mockResolvedValue({ data, error });
    expect(
      await syncFidePlayer(
        holder(1503014, { fide_rating_verified: false }),
        "2026-07-02T00:00:00.000Z",
      ),
    ).toBe(expected);
  });
});

describe("saveUnlistedFidePlayer", () => {
  it("adds a nameless record and an empty rating month, keeping any there", async () => {
    vi.clearAllMocks();
    mockUpsert.mockResolvedValue({ error: null });
    expect(
      await saveUnlistedFidePlayer(35700001, "2026-07-31T17:00:00.000Z"),
    ).toBeNull();
    expect(mockFrom.mock.calls).toEqual([["fide_players"], ["fide_ratings"]]);
    expect(mockUpsert.mock.calls).toEqual([
      [{ id: 35700001 }, { onConflict: "id", ignoreDuplicates: true }],
      [
        { id: 35700001, month: "2026-08-01" },
        { onConflict: "id,month", ignoreDuplicates: true },
      ],
    ]);
  });
});
