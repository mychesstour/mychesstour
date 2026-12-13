import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { FidePlayer } from "@/services/fide/fide";

const {
  mockUpsert,
  mockNeq,
  mockOr,
  mockMaybeSingle,
  mockSingle,
  mockFrom,
  mockGetClaims,
  mockFetchFidePlayer,
  mockUpdate,
  mockUpdateEq,
  mockRemove,
} = vi.hoisted(() => {
  const mockUpsert = vi.fn();
  const mockOr = vi.fn();
  const mockNeq = vi.fn(() => ({ or: mockOr }));
  const mockMaybeSingle = vi.fn();
  const mockSingle = vi.fn();
  const eq = vi.fn(() => ({
    maybeSingle: mockMaybeSingle,
    single: mockSingle,
  }));
  const select = vi.fn(() => ({ eq, neq: mockNeq }));
  const mockUpdateEq = vi.fn();
  const mockUpdate = vi.fn(() => ({ eq: mockUpdateEq }));
  const mockFrom = vi.fn(() => ({
    select,
    upsert: mockUpsert,
    update: mockUpdate,
  }));
  return {
    mockUpdate,
    mockUpdateEq,
    mockRemove: vi.fn(),
    mockUpsert,
    mockNeq,
    mockOr,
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
    auth: { getClaims: mockGetClaims },
  }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ getAll: () => [], set: vi.fn() }),
}));
// Keep the real buildFideProfileUpdate/matchesFideName; only stub the network fetch.
vi.mock("@/services/fide/fide", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/fide/fide")>();
  return { ...actual, fetchFidePlayer: mockFetchFidePlayer };
});

import { PATCH } from "../route";
import { hitWindow } from "@/services/rate-limit/window";
import { appIdFor } from "@/test/identity";

const USER = "bbbbbbbb-0000-0000-0000-000000000001";

const CARLSEN: FidePlayer = {
  name: "Carlsen, Magnus",
  standard: 2823,
  rapid: 2803,
  blitz: 2860,
  title: "GM",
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
    // No existing profile row by default (all fields null).
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    // users name lookup for name validation.
    mockSingle.mockResolvedValue({
      data: { first_name: "Magnus", last_name: "Carlsen" },
      error: null,
    });
    mockUpsert.mockResolvedValue({ error: null });
    mockOr.mockResolvedValue({ data: [], error: null });
  });
  afterEach(() => vi.restoreAllMocks());

  it("fetches and stores ratings/title/flags when a new FIDE ID resolves", async () => {
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).toHaveBeenCalledWith(1503014);
    const payload = mockUpsert.mock.calls[0][0];
    expect(payload.fide_id).toBe(1503014);
    expect(payload).toMatchObject({
      fide_standard_rating: 2823,
      fide_rapid_rating: 2803,
      fide_blitz_rating: 2860,
    });
    expect(payload.title).toBe("GM");
    expect(payload.fide_name_verified).toBe(true);
    expect(payload.fide_verified_name).toBe("Carlsen, Magnus");
    expect(typeof payload.fide_rating_synced_at).toBe("string");
  });

  it("rejects a FIDE ID registered to someone else, saving nothing", async () => {
    mockSingle.mockResolvedValue({
      data: { first_name: "Someone", last_name: "Else" },
      error: null,
    });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014, gender: "male" }));
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("FIDE_NAME_MISMATCH");
    expect(error.message).toContain("1503014");
    expect(error.message).toContain("Carlsen, Magnus");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("rejects the FIDE ID when the player's name can't be read", async () => {
    mockSingle.mockResolvedValue({ data: null, error: null });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(422);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("rejects a FIDE ID that does not exist on FIDE (404/not found)", async () => {
    mockFetchFidePlayer.mockResolvedValue(null);
    const res = await PATCH(makeReq({ fide_id: 999999999 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("refuses an unchecked FIDE ID when FIDE is unreachable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchFidePlayer.mockRejectedValue(new Error("network down"));
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("FIDE_UNAVAILABLE");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("refuses a nationality that isn't an ISO alpha-2 code", async () => {
    const res = await PATCH(makeReq({ nationality: "Malaysia" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("does not call FIDE for a non-FIDE field update", async () => {
    const res = await PATCH(makeReq({ nationality: "MY" }));
    expect(res.status).toBe(200);
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
  });

  it("does not re-fetch when the submitted FIDE ID equals the existing one", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { fide_id: 1503014 },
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
    expect(mockUpsert).not.toHaveBeenCalled();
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
    expect(mockUpsert).not.toHaveBeenCalled();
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
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockSingle.mockResolvedValue({
      data: { account_type: "self" },
      error: null,
    });
    mockUpsert.mockResolvedValue({ error: null });
  });

  it("refuses an under-18 date of birth on a self-managed account, pointing to a guardian", async () => {
    const res = await PATCH(makeReq({ date_of_birth: CHILD_DOB }));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error.code).toBe("UNDER_18");
    expect(json.error.message).toMatch(/18 or over/);
    expect(json.error.message).toMatch(/parent or guardian/);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("saves an adult date of birth without looking up the account type", async () => {
    const res = await PATCH(makeReq({ date_of_birth: "1990-01-01" }));
    expect(res.status).toBe(200);
    expect(mockSingle).not.toHaveBeenCalled();
    expect(mockUpsert.mock.calls[0][0].date_of_birth).toBe("1990-01-01");
  });

  it("exempts a managed account", async () => {
    mockSingle.mockResolvedValue({
      data: { account_type: "managed" },
      error: null,
    });
    const res = await PATCH(makeReq({ date_of_birth: CHILD_DOB }));
    expect(res.status).toBe(200);
    expect(mockUpsert.mock.calls[0][0].date_of_birth).toBe(CHILD_DOB);
  });

  it("doesn't re-check a date of birth that is already stored", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { date_of_birth: CHILD_DOB },
      error: null,
    });
    const res = await PATCH(
      makeReq({ date_of_birth: CHILD_DOB, nationality: "MY" }),
    );
    expect(res.status).toBe(200);
    expect(mockSingle).not.toHaveBeenCalled();
  });

  it("500s when the account type can't be read", async () => {
    mockSingle.mockResolvedValue({ data: null, error: { message: "db down" } });
    const res = await PATCH(makeReq({ date_of_birth: CHILD_DOB }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/profile — FIDE and MCF IDs held by another player", () => {
  const UNIQUE_VIOLATION = {
    code: "23505",
    message:
      'duplicate key value violates unique constraint "player_profiles_mcf_id_key"',
    details: "Key (mcf_id)=(4242) already exists.",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockSingle.mockResolvedValue({
      data: { first_name: "Magnus", last_name: "Carlsen" },
      error: null,
    });
    mockUpsert.mockResolvedValue({ error: null });
    mockOr.mockResolvedValue({ data: [], error: null });
    mockFetchFidePlayer.mockResolvedValue(CARLSEN);
  });

  it("looks for the new IDs on every other profile", async () => {
    const res = await PATCH(makeReq({ fide_id: 1503014, mcf_id: 4242 }));
    expect(res.status).toBe(200);
    expect(mockNeq).toHaveBeenCalledWith("user_id", appIdFor(USER));
    expect(mockOr).toHaveBeenCalledWith("fide_id.eq.1503014,mcf_id.eq.4242");
  });

  it("409s a FIDE ID another player holds before calling FIDE, saving nothing", async () => {
    mockOr.mockResolvedValue({
      data: [{ fide_id: 1503014, mcf_id: null }],
      error: null,
    });
    const res = await PATCH(makeReq({ fide_id: 1503014 }));
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error.code).toBe("PLAYER_ID_TAKEN");
    expect(error.message).toContain("FIDE ID 1503014");
    expect(error.message).toContain("already linked to another player");
    expect(mockFetchFidePlayer).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("409s an MCF ID another player holds, saving nothing", async () => {
    mockOr.mockResolvedValue({
      data: [{ fide_id: null, mcf_id: 4242 }],
      error: null,
    });
    const res = await PATCH(makeReq({ mcf_id: 4242, gender: "male" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain("MCF ID 4242");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("doesn't look up IDs that aren't changing", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { fide_id: 1503014, mcf_id: 4242 },
      error: null,
    });
    const res = await PATCH(
      makeReq({ fide_id: 1503014, mcf_id: 4242, gender: "male" }),
    );
    expect(res.status).toBe(200);
    expect(mockOr).not.toHaveBeenCalled();
  });

  it("500s when the ID check fails, saving nothing", async () => {
    mockOr.mockResolvedValue({ data: null, error: { message: "db down" } });
    const res = await PATCH(makeReq({ mcf_id: 4242 }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("409s when the unique index catches an ID taken since the check", async () => {
    mockUpsert.mockResolvedValue({ error: UNIQUE_VIOLATION });
    const res = await PATCH(makeReq({ mcf_id: 4242 }));
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error.code).toBe("PLAYER_ID_TAKEN");
    expect(error.message).toContain("MCF ID 4242");
  });

  it("still 500s on any other save error", async () => {
    mockUpsert.mockResolvedValue({
      error: { code: "23505", message: "player_profiles_pkey" },
    });
    const res = await PATCH(makeReq({ mcf_id: 4242 }));
    expect(res.status).toBe(500);
  });
});

describe("PATCH /api/v1/profile — avatar", () => {
  const OWN = `users/${appIdFor(USER)}/1700000000000.png`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER } },
      error: null,
    });
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mockSingle.mockResolvedValue({
      data: { avatar_path: `users/${appIdFor(USER)}/old.png` },
      error: null,
    });
    mockUpdateEq.mockResolvedValue({ error: null });
    mockRemove.mockResolvedValue({ error: null });
  });
  afterEach(() => vi.restoreAllMocks());

  it("stores a path in the caller's own folder and removes the old file", async () => {
    const res = await PATCH(makeReq({ avatar_path: OWN }));
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({ avatar_path: OWN });
    expect(mockRemove).toHaveBeenCalledWith([
      `users/${appIdFor(USER)}/old.png`,
    ]);
  });

  it("clears the avatar with null", async () => {
    const res = await PATCH(makeReq({ avatar_path: null }));
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({ avatar_path: null });
  });

  it.each([
    `https://project.supabase.co/storage/v1/object/public/avatars/${OWN}`,
    "users/cccccccc-0000-0000-0000-000000000009/1.png",
    `users/${appIdFor(USER)}/nested/1.png`,
  ])("400 for a path outside the caller's folder: %s", async (path) => {
    const res = await PATCH(makeReq({ avatar_path: path }));
    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
