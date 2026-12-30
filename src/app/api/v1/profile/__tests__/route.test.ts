import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { FidePlayer } from "@/services/fide/fide";

const {
  mockSaveProfile,
  mockNeq,
  mockTaken,
  mockTakenFilter,
  mockNationalRatingIds,
  mockRemoveNationalRatingIds,
  mockMaybeSingle,
  mockSingle,
  mockFrom,
  mockGetClaims,
  mockFetchFidePlayer,
  mockUpdate,
  mockUpdateEq,
  mockRemove,
  mockUpsert,
} = vi.hoisted(() => {
  const mockSaveProfile = vi.fn();
  const mockTaken = vi.fn();
  const mockTakenFilter = vi.fn();
  const taken = {
    eq: (...args: unknown[]) => {
      mockTakenFilter(...args);
      return taken;
    },
    or: (filter: string) => {
      mockTakenFilter(filter);
      return taken;
    },
    limit: mockTaken,
  };
  const mockNeq = vi.fn(() => taken);
  const mockNationalRatingIds = vi.fn();
  const mockRemoveNationalRatingIds = vi.fn();
  const removal = { eq: vi.fn(() => removal), in: mockRemoveNationalRatingIds };
  const mockMaybeSingle = vi.fn();
  const mockSingle = vi.fn();
  const eq: ReturnType<typeof vi.fn> = vi.fn(() => ({
    eq,
    maybeSingle: mockMaybeSingle,
    single: mockSingle,
  }));
  const select = vi.fn(() => ({ eq, neq: mockNeq }));
  const mockUpdateEq = vi.fn();
  const mockUpdate = vi.fn(() => ({ eq: mockUpdateEq }));
  const saveProfile = vi.fn((payload: unknown) => ({
    eq: vi.fn(() => mockSaveProfile(payload)),
  }));
  const mockUpsert = vi.fn();
  const mockFrom = vi.fn((table: string) => ({
    select,
    update: table === "players" ? saveProfile : mockUpdate,
    upsert:
      table === "player_national_rating_ids"
        ? mockNationalRatingIds
        : mockUpsert,
    delete: () => removal,
  }));
  return {
    mockUpsert,
    mockUpdate,
    mockUpdateEq,
    mockRemove: vi.fn(),
    mockSaveProfile,
    mockNeq,
    mockTaken,
    mockTakenFilter,
    mockNationalRatingIds,
    mockRemoveNationalRatingIds,
    mockMaybeSingle,
    mockSingle,
    mockFrom,
    mockGetClaims: vi.fn(),
    mockFetchFidePlayer: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: mockFrom,
    storage: { from: () => ({ remove: mockRemove }) },
  },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
    auth: { getClaims: mockGetClaims },
  }),
}));
vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ from: mockFrom }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));
// Keep the real saveFideRatings; only stub the network fetch.
vi.mock("@/services/fide/fide", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/fide/fide")>();
  return { ...actual, fetchFidePlayer: mockFetchFidePlayer };
});

import { PATCH } from "../route";
import { hitWindow } from "@/services/rate-limit/window";
import { appIdFor } from "@/test/identity";

const USER = "bbbbbbbb-0000-0000-0000-000000000001";
const PLAYER_ROW = {
  id: "player-1",
  first_name: "Magnus",
  last_name: "Carlsen",
  name: "CARLSEN MAGNUS",
};

const CARLSEN: FidePlayer = {
  name: "Carlsen, Magnus",
  federation: "NOR",
  status: "active",
  standard: 2823,
  rapid: 2803,
  blitz: 2860,
  title: "GM",
};

const MY_4242 = {
  national_rating_ids: [{ country: "MY", national_rating_id: 4242 }],
};

function makeReq(body: object) {
  return new NextRequest("http://localhost/api/v1/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/v1/profile — FIDE sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: PLAYER_ROW, error: null });
    mockSaveProfile.mockResolvedValue({ error: null });
    mockTaken.mockResolvedValue({ data: [], error: null });
    mockUpsert.mockResolvedValue({ error: null });
  });
  afterEach(() => vi.restoreAllMocks());

  it("fetches and stores ratings/title/flags when a new FIDE ID resolves", async () => {
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).toHaveBeenCalledWith(1503014);
    expect(mockFrom).toHaveBeenCalledWith("fide_players");
    expect(mockUpsert).toHaveBeenCalledWith(
      {
        id: 1503014,
        name: "Carlsen, Magnus",
        federation: "NOR",
        title: "GM",
        status: "active",
      },
      { onConflict: "id" },
    );
    expect(mockFrom).toHaveBeenCalledWith("fide_ratings");
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1503014,
        standard: 2823,
        rapid: 2803,
        blitz: 2860,
      }),
      { onConflict: "id,month" },
    );
    const payload = mockSaveProfile.mock.calls[0][0];
    expect(payload).toEqual({
      fide_id: 1503014,
      fide_rating_verified: true,
    });
  });

  it("rejects a FIDE ID registered to someone else, saving nothing", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, first_name: "Someone", last_name: "Else" },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014, gender: "male" }));
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("FIDE_NAME_MISMATCH");
    expect(error.message).toContain("1503014");
    expect(error.message).toContain("Carlsen, Magnus");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("404s when the account has no player row, saving nothing", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(404);
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("asks the player to check a FIDE ID that isn't on FIDE, saving nothing", async () => {
    mockFetchFidePlayer.mockResolvedValue(null);
    const res = await PATCH(makeReq({ fide_id: 999999999 }));
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error.code).toBe("FIDE_ID_UNLISTED");
    expect(error.message).toContain("999999999");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("saves an unlisted FIDE ID as unconfirmed once the player accepts it", async () => {
    mockFetchFidePlayer.mockResolvedValue(null);
    const res = await PATCH(
      makeReq({ fide_id: 999999999, accept_unlisted_fide_id: true }),
    );
    expect(res.status).toBe(200);
    expect(mockSaveProfile).toHaveBeenCalledExactlyOnceWith({
      fide_id: 999999999,
      fide_rating_verified: false,
    });
    expect(mockUpsert).toHaveBeenNthCalledWith(
      1,
      { id: 999999999 },
      { onConflict: "id", ignoreDuplicates: true },
    );
    expect(mockUpsert).toHaveBeenNthCalledWith(
      2,
      { id: 999999999, month: expect.stringMatching(/^\d{4}-\d{2}-01$/) },
      { onConflict: "id,month", ignoreDuplicates: true },
    );
  });

  it("saves nothing on the player when the unlisted ID's rows can't be added", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchFidePlayer.mockResolvedValue(null);
    mockUpsert.mockResolvedValueOnce({ error: { message: "db down" } });
    const res = await PATCH(
      makeReq({ fide_id: 999999999, accept_unlisted_fide_id: true }),
    );
    expect(res.status).toBe(500);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("verifies an unverified FIDE ID saved again once FIDE lists it", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 1503014, fide_rating_verified: false },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(200);
    expect(mockSaveProfile).toHaveBeenCalledExactlyOnceWith({
      fide_id: 1503014,
      fide_rating_verified: true,
    });
  });

  it("doesn't ask again about a FIDE ID already saved as unconfirmed", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 999999999, fide_rating_verified: false },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(null);
    const res = await PATCH(makeReq({ fide_id: 999999999 }));
    expect(res.status).toBe(200);
    expect(mockSaveProfile).toHaveBeenCalledExactlyOnceWith({
      fide_id: 999999999,
      fide_rating_verified: false,
    });
  });

  it("replaces an unconfirmed FIDE ID with one FIDE lists", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 999999999, fide_rating_verified: false },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(200);
    expect(mockSaveProfile).toHaveBeenCalledExactlyOnceWith({
      fide_id: 1503014,
      fide_rating_verified: true,
    });
  });

  it("removes an unconfirmed FIDE ID", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 999999999, fide_rating_verified: false },
      error: null,
    });
    const res = await PATCH(makeReq({ fide_id: null }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
    expect(mockSaveProfile).toHaveBeenCalledExactlyOnceWith({
      fide_id: null,
      fide_rating_verified: false,
    });
  });

  it("refuses an unlisted FIDE ID once one is confirmed", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 1503014, fide_rating_verified: true },
      error: null,
    });
    const res = await PATCH(
      makeReq({ fide_id: 999999999, accept_unlisted_fide_id: true }),
    );
    expect(res.status).toBe(400);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("refuses a FIDE ID under another name even if the player accepts it", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, first_name: "Someone", last_name: "Else" },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(
      makeReq({ fide_id: 1503014, accept_unlisted_fide_id: true }),
    );
    expect(res.status).toBe(422);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("refuses an unchecked FIDE ID when FIDE is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchFidePlayer.mockRejectedValue(new Error("network down"));
    const res = await PATCH(
      makeReq({ fide_id: 1503014, accept_unlisted_fide_id: true }),
    );
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("FIDE_UNAVAILABLE");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("refuses a nationality that isn't an ISO alpha-2 code", async () => {
    const res = await PATCH(makeReq({ nationality: "Malaysia" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("does not call FIDE for a non-FIDE field update", async () => {
    const res = await PATCH(makeReq({ nationality: "MY" }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
  });

  it("does not re-fetch when the submitted FIDE ID equals the existing one", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, fide_id: 1503014, fide_rating_verified: true },
      error: null,
    });
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
  });

  it("429s a save once the user is over the profile-save limit, saving nothing", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(300);
    const res = await PATCH(makeReq({ nationality: "MY" }));

    expect(hitWindow).toHaveBeenCalledWith(
      `development:ratelimit:profileSave:user:${appIdFor(USER)}`,
      30,
      600,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("300");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("counts only new FIDE IDs against the lookup limit", async () => {
    await PATCH(makeReq({ nationality: "MY" }));
    expect(hitWindow).not.toHaveBeenCalledWith(
      expect.stringContaining("development:ratelimit:fideLookup:"),
      expect.anything(),
      expect.anything(),
    );
  });

  it("429s a new FIDE ID once over the lookup limit, without calling FIDE", async () => {
    // The profile-save bucket passes; the FIDE lookup bucket is over.
    vi.mocked(hitWindow).mockResolvedValueOnce(0).mockResolvedValueOnce(1800);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));

    expect(hitWindow).toHaveBeenCalledWith(
      `development:ratelimit:fideLookup:user:${appIdFor(USER)}`,
      10,
      3600,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("1800");
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/profile — under-18 date of birth", () => {
  const thisYear = Number(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kuala_Lumpur",
      year: "numeric",
    }).format(new Date()),
  );
  const CHILD_DOB = `${thisYear - 10}-06-15`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: PLAYER_ROW, error: null });
    mockSaveProfile.mockResolvedValue({ error: null });
    mockUpdateEq.mockResolvedValue({ error: null });
  });

  it("refuses an under-18 date of birth on an account, pointing to a guardian", async () => {
    const res = await PATCH(makeReq({ date_of_birth: CHILD_DOB }));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error.code).toBe("UNDER_18");
    expect(json.error.message).toMatch(/18 or over/);
    expect(json.error.message).toMatch(/parent or guardian/);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("saves an adult date of birth", async () => {
    const res = await PATCH(makeReq({ date_of_birth: "1990-01-01" }));
    expect(res.status).toBe(200);
    expect(mockSingle).not.toHaveBeenCalled();
    expect(mockFrom).toHaveBeenCalledWith("player_details");
    expect(mockUpdate).toHaveBeenCalledWith({ date_of_birth: "1990-01-01" });
    expect(mockUpdateEq).toHaveBeenCalledWith("player_id", PLAYER_ROW.id);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("refuses to clear a date of birth", async () => {
    const res = await PATCH(makeReq({ date_of_birth: null }));
    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("doesn't re-check a date of birth that is already stored", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, date_of_birth: CHILD_DOB },
      error: null,
    });
    const res = await PATCH(
      makeReq({ date_of_birth: CHILD_DOB, nationality: "MY" }),
    );
    expect(res.status).toBe(200);
    expect(mockSingle).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/profile — IDs held by another player", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: PLAYER_ROW, error: null });
    mockSaveProfile.mockResolvedValue({ error: null });
    mockTaken.mockResolvedValue({ data: [], error: null });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    mockUpsert.mockResolvedValue({ error: null });
    mockNationalRatingIds.mockResolvedValue({ error: null });
  });

  it("looks for the new IDs on every other player, by country", async () => {
    const res = await PATCH(
      makeReq({
        fide_id: 1503014,
        national_rating_ids: [
          { country: "MY", national_rating_id: 4242 },
          { country: "SG", national_rating_id: 77 },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(mockNeq.mock.calls).toEqual([
      ["id", PLAYER_ROW.id],
      ["player_id", PLAYER_ROW.id],
    ]);
    expect(mockTakenFilter.mock.calls).toEqual([
      ["fide_id", 1503014],
      ["fide_rating_verified", true],
      ["verified", true],
      [
        "and(country.eq.MY,national_rating_id.eq.4242),and(country.eq.SG,national_rating_id.eq.77)",
      ],
    ]);
  });

  it("409s a FIDE ID another player holds before calling FIDE, saving nothing", async () => {
    mockTaken.mockResolvedValue({ data: [{ id: "player-2" }], error: null });
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error.code).toBe("PLAYER_ID_TAKEN");
    expect(error.message).toContain("FIDE ID 1503014");
    expect(error.message).toContain("already linked to another player");
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("409s a national rating ID another player holds, saving nothing", async () => {
    mockTaken.mockResolvedValue({
      data: [{ country: "MY", national_rating_id: 4242 }],
      error: null,
    });
    const res = await PATCH(makeReq({ ...MY_4242, gender: "male" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain(
      "National rating ID 4242 (Malaysia)",
    );
    expect(mockSaveProfile).not.toHaveBeenCalled();
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it("doesn't look up IDs that aren't changing", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: {
        ...PLAYER_ROW,
        fide_id: 1503014,
        national_rating_ids: [
          { country: "MY", national_rating_id: 4242, verified: false },
        ],
      },
      error: null,
    });
    const res = await PATCH(
      makeReq({ fide_id: 1503014, ...MY_4242, gender: "male" }),
    );
    expect(res.status).toBe(200);
    expect(mockTaken).not.toHaveBeenCalled();
  });

  it("500s when the ID check fails, saving nothing", async () => {
    mockTaken.mockResolvedValue({ data: null, error: { message: "db down" } });
    const res = await PATCH(makeReq(MY_4242));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it("409s when a unique index catches an ID taken since the check", async () => {
    mockNationalRatingIds.mockResolvedValue({ error: { code: "23505" } });
    const national = await PATCH(makeReq(MY_4242));
    expect(national.status).toBe(409);
    expect((await national.json()).error.message).toContain(
      "National rating ID 4242",
    );

    mockSaveProfile.mockResolvedValue({
      error: { code: "23505", message: '"uq_players_fide_id"' },
    });
    const fide = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(fide.status).toBe(409);
    expect((await fide.json()).error.code).toBe("PLAYER_ID_TAKEN");
  });

  it("still 500s on any other save error", async () => {
    mockNationalRatingIds.mockResolvedValue({ error: { code: "57014" } });
    expect((await PATCH(makeReq(MY_4242))).status).toBe(500);
    mockSaveProfile.mockResolvedValue({
      error: { code: "23505", message: "players_pkey" },
    });
    expect((await PATCH(makeReq({ fide_id: 1503014 }))).status).toBe(500);
  });
});

describe("PATCH /api/v1/profile — national rating IDs", () => {
  const list = { onConflict: "player_id,country" };
  const row = (changes: object = {}) => ({
    player_id: PLAYER_ROW.id,
    country: "MY",
    national_rating_id: 4242,
    verified: true,
    ...changes,
  });
  const playerWith = (national_rating_id: number, verified = false) =>
    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        ...PLAYER_ROW,
        national_rating_ids: [{ country: "MY", national_rating_id, verified }],
      },
      error: null,
    });
  const listed = (data: { name: string } | null) =>
    mockMaybeSingle.mockResolvedValueOnce({ data, error: null });

  beforeEach(() => {
    vi.clearAllMocks();
    mockMaybeSingle.mockReset();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: PLAYER_ROW, error: null });
    mockTaken.mockResolvedValue({ data: [], error: null });
    mockNationalRatingIds.mockResolvedValue({ error: null });
    mockRemoveNationalRatingIds.mockResolvedValue({ error: null });
  });

  it("confirms an ID listed under the player's name", async () => {
    const res = await PATCH(makeReq(MY_4242));
    expect(res.status).toBe(200);
    expect(mockFrom).toHaveBeenCalledWith("national_players");
    expect(mockNationalRatingIds).toHaveBeenCalledExactlyOnceWith(
      [row()],
      list,
    );
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("saves an ID from a country without an imported list, unconfirmed", async () => {
    const res = await PATCH(
      makeReq({
        national_rating_ids: [{ country: "sg", national_rating_id: 77 }],
      }),
    );
    expect(res.status).toBe(200);
    expect(mockFrom).not.toHaveBeenCalledWith("national_players");
    expect(mockNationalRatingIds).toHaveBeenCalledExactlyOnceWith(
      [row({ country: "SG", national_rating_id: 77, verified: false })],
      list,
    );
  });

  it("asks the player to check an unlisted ID, saving nothing", async () => {
    playerWith(4241);
    listed(null);
    const res = await PATCH(makeReq({ ...MY_4242, gender: "male" }));
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error).toMatchObject({
      code: "NATIONAL_RATING_ID_UNLISTED",
      country: "MY",
    });
    expect(error.message).toContain("4242");
    expect(mockSaveProfile).not.toHaveBeenCalled();
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it("saves an unlisted ID as unconfirmed once the player accepts it", async () => {
    playerWith(4241);
    listed(null);
    const [change] = MY_4242.national_rating_ids;
    const res = await PATCH(
      makeReq({ national_rating_ids: [{ ...change, accept_unlisted: true }] }),
    );
    expect(res.status).toBe(200);
    expect(mockNationalRatingIds).toHaveBeenCalledExactlyOnceWith(
      [row({ verified: false })],
      list,
    );
  });

  it("doesn't ask again about an ID already saved as unconfirmed", async () => {
    playerWith(4242);
    listed(null);
    const res = await PATCH(makeReq(MY_4242));
    expect(res.status).toBe(200);
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it("removes an unconfirmed ID", async () => {
    playerWith(4241);
    const res = await PATCH(
      makeReq({
        national_rating_ids: [{ country: "MY", national_rating_id: null }],
      }),
    );
    expect(res.status).toBe(200);
    expect(mockRemoveNationalRatingIds).toHaveBeenCalledExactlyOnceWith(
      "country",
      ["MY"],
    );
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it("refuses an ID listed under another name, saving nothing", async () => {
    playerWith(4241);
    listed({ name: "CONTOH SATU" });
    const res = await PATCH(makeReq(MY_4242));
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("NATIONAL_NAME_MISMATCH");
    expect(error.message).toContain("CONTOH SATU");
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });

  it.each([4242, null])(
    "refuses to change a confirmed ID to %s",
    async (national_rating_id) => {
      playerWith(4241, true);
      const res = await PATCH(
        makeReq({
          national_rating_ids: [
            { country: "MY", national_rating_id, accept_unlisted: true },
          ],
        }),
      );
      expect(res.status).toBe(400);
      expect(mockNationalRatingIds).not.toHaveBeenCalled();
      expect(mockRemoveNationalRatingIds).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["something other than a list", { country: "MY", national_rating_id: 1 }],
    ["an unknown country", [{ country: "Malaysia", national_rating_id: 1 }]],
    ["an ID of zero", [{ country: "MY", national_rating_id: 0 }]],
    ["an ID that isn't a number", [{ country: "MY", national_rating_id: "1" }]],
    ["an entry that isn't an object", [null]],
    [
      "one country twice",
      [
        { country: "MY", national_rating_id: 1 },
        { country: "MY", national_rating_id: 2 },
      ],
    ],
  ])("refuses %s", async (_, national_rating_ids) => {
    const res = await PATCH(makeReq({ national_rating_ids }));
    expect(res.status).toBe(400);
    expect(mockNationalRatingIds).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/profile — identity document", () => {
  const PASSPORT = {
    id_type: "passport",
    id_number: "a 1234 5678",
  };
  const player = {
    ...PLAYER_ROW,
    date_of_birth: "1990-01-01",
    nationality: "MY",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle
      .mockReset()
      .mockResolvedValueOnce({ data: player, error: null })
      .mockResolvedValue({ data: null, error: null });
    mockSaveProfile.mockResolvedValue({ error: null });
    mockUpdateEq.mockResolvedValue({ error: null });
  });

  it("stores a hash and the last 4 characters, never the number", async () => {
    const res = await PATCH(makeReq(PASSPORT));
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledExactlyOnceWith({
      id_type: "passport",
      id_hash: createHmac("sha256", "dummy")
        .update("MY:A12345678")
        .digest("hex"),
      id_last4: "5678",
    });
  });

  it("hashes a passport with the nationality sent with it, and needs one", async () => {
    mockMaybeSingle
      .mockReset()
      .mockResolvedValueOnce({
        data: { ...player, nationality: null },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { ...player, nationality: null },
        error: null,
      })
      .mockResolvedValue({ data: null, error: null });
    const refused = await PATCH(makeReq(PASSPORT));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("nationality");
    expect(mockUpdate).not.toHaveBeenCalled();

    const saved = await PATCH(makeReq({ ...PASSPORT, nationality: "SG" }));
    expect(saved.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({
      id_type: "passport",
      id_hash: createHmac("sha256", "dummy")
        .update("SG:A12345678")
        .digest("hex"),
      id_last4: "5678",
    });
  });

  it("checks a MyKad number against a date of birth sent with it", async () => {
    mockMaybeSingle
      .mockReset()
      .mockResolvedValueOnce({ data: PLAYER_ROW, error: null })
      .mockResolvedValue({ data: null, error: null });
    const res = await PATCH(
      makeReq({
        date_of_birth: "1990-01-01",
        id_type: "nric",
        id_number: "900102-14-5678",
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("date of birth");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("refuses to replace the document on file", async () => {
    mockMaybeSingle.mockReset().mockResolvedValue({
      data: { ...player, id_type: "nric" },
      error: null,
    });
    const res = await PATCH(makeReq(PASSPORT));
    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("409s another player's document, saving nothing", async () => {
    mockMaybeSingle.mockResolvedValueOnce({
      data: {
        player_id: "player-2",
        player: { user_id: "someone", guardianships: [] },
      },
      error: null,
    });
    const res = await PATCH(makeReq({ ...PASSPORT, gender: "male" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("IDENTITY_IN_USE");
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("409s when the unique constraint catches a document taken since the check, before the rest is saved", async () => {
    mockUpdateEq.mockResolvedValue({
      error: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "uq_player_details_identity"',
      },
    });
    const res = await PATCH(makeReq({ ...PASSPORT, gender: "male" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("IDENTITY_IN_USE");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/profile — avatar", () => {
  const OWN = `players/${PLAYER_ROW.id}/1700000000000.png`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({
      data: { ...PLAYER_ROW, avatar_path: `players/${PLAYER_ROW.id}/old.png` },
      error: null,
    });
    mockSaveProfile.mockResolvedValue({ error: null });
    mockRemove.mockResolvedValue({ error: null });
  });
  afterEach(() => vi.restoreAllMocks());

  it("stores a path in the caller's own folder and removes the old file", async () => {
    const res = await PATCH(makeReq({ avatar_path: OWN }));
    expect(res.status).toBe(200);
    expect(mockFrom).not.toHaveBeenCalledWith("users");
    expect(mockSaveProfile).toHaveBeenCalledWith({ avatar_path: OWN });
    expect(mockRemove).toHaveBeenCalledWith([
      `players/${PLAYER_ROW.id}/old.png`,
    ]);
  });

  it("clears the avatar with null", async () => {
    const res = await PATCH(makeReq({ avatar_path: null }));
    expect(res.status).toBe(200);
    expect(mockSaveProfile).toHaveBeenCalledWith({ avatar_path: null });
  });

  it.each([
    `https://project.supabase.co/storage/v1/object/public/avatars/${OWN}`,
    "players/cccccccc-0000-0000-0000-000000000009/1.png",
    `players/${PLAYER_ROW.id}/nested/1.png`,
    `users/${appIdFor(USER)}/1.png`,
  ])("400 for a path outside the caller's folder: %s", async (path) => {
    const res = await PATCH(makeReq({ avatar_path: path }));
    expect(res.status).toBe(400);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });
});
