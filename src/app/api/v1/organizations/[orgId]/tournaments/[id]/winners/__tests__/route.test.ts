import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockFrom,
  mockRpc,
  mockGetClaims,
  mockHasPermission,
  mockListWinners,
  tables,
} = vi.hoisted(() => {
  const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "maybeSingle", "single"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(
        tables[table]?.shift() ?? { data: null, error: null },
      ).then(onfulfilled, onrejected);
    return b;
  }
  return {
    tables,
    mockFrom: vi.fn((table: string) => makeBuilder(table)),
    mockRpc: vi.fn(),
    mockGetClaims: vi.fn(),
    mockHasPermission: vi.fn(),
    mockListWinners: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetClaims,
  hasOrgPermission: mockHasPermission,
}));
vi.mock("@/services/prizes/winners", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/prizes/winners")>()),
  listTournamentWinners: mockListWinners,
}));

import { GET, POST } from "../route";
import { DELETE } from "../[winnerId]/route";

const USER_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const T_ID = "cccccccc-0000-4000-8000-000000000001";
const WINNER = "dddddddd-0000-4000-8000-000000000001";
const ROW_ID = "eeeeeeee-0000-4000-8000-000000000001";
const params = { params: Promise.resolve({ orgId: ORG_ID, id: T_ID }) };
const url = `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${T_ID}/winners`;

const post = (body: unknown) =>
  POST(
    new NextRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params,
  );

const remove = (winnerId = ROW_ID) =>
  DELETE(new NextRequest(`${url}/${winnerId}`, { method: "DELETE" }), {
    params: Promise.resolve({ orgId: ORG_ID, id: T_ID, winnerId }),
  });

const VALID = { user_id: WINNER, category: "Open", place: "2nd" };

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  mockGetClaims.mockResolvedValue({ id: USER_ID });
  mockHasPermission.mockResolvedValue(true);
  tables.organizations = [
    { data: { id: ORG_ID, approval_status: "approved" }, error: null },
  ];
  tables.tournaments = [{ data: { id: T_ID }, error: null }];
  mockRpc.mockResolvedValue({ data: ROW_ID, error: null });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST winners", () => {
  it("records the winner through record_tournament_winner", async () => {
    const res = await post(VALID);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: ROW_ID } });
    expect(mockHasPermission).toHaveBeenCalledWith(
      USER_ID,
      ORG_ID,
      "tournament.edit",
    );
    expect(mockRpc).toHaveBeenCalledWith("record_tournament_winner", {
      p_tournament_id: T_ID,
      p_category: "Open",
      p_place: "2nd",
      p_user_id: WINNER,
      p_entered_by: USER_ID,
    });
  });

  it("records a special prize with no place", async () => {
    await post({ user_id: WINNER, category: " Best Junior ", place: "  " });
    expect(mockRpc.mock.calls[0][1]).toMatchObject({
      p_category: "Best Junior",
      p_place: null,
    });
  });

  it.each([
    [{ ...VALID, user_id: "nope" }, "user_id must be a valid ID"],
    [{ ...VALID, category: "" }, "category is required"],
    [{ ...VALID, place: 3 }, "place must be text or null"],
    [
      { ...VALID, place: "x".repeat(51) },
      "place must be 50 characters or fewer",
    ],
  ])("refuses %j", async (body, message) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe(message);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("explains a refusal in plain words", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "TOURNAMENT_WINNER_NOT_ALLOWED: prize_paid_by_platform",
      },
    });
    const res = await post(VALID);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: {
        code: "WINNER_REFUSED",
        message:
          "MY Chess Tour pays this prize, so enter its winner with the amount instead.",
      },
    });
  });

  it("409s the same winner twice for one prize", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "23505", message: "dup" },
    });
    const res = await post(VALID);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ALREADY_RECORDED");
  });

  it("needs tournament.edit", async () => {
    mockHasPermission.mockResolvedValue(false);
    const res = await post(VALID);
    expect(res.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("404s another organization's tournament", async () => {
    tables.tournaments = [{ data: null, error: null }];
    const res = await post(VALID);
    expect(res.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("500s an unexpected database error", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "boom" },
    });
    const res = await post(VALID);
    expect(res.status).toBe(500);
  });
});

describe("GET winners", () => {
  it("lists the winners for tournament viewers", async () => {
    const winners = [{ id: ROW_ID, winner_name: "Aisyah Rahman" }];
    mockListWinners.mockResolvedValue({ ok: true, winners });
    const res = await GET(new NextRequest(url), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { winners } });
    expect(mockHasPermission).toHaveBeenCalledWith(
      USER_ID,
      ORG_ID,
      "tournament.view",
    );
    expect(mockListWinners).toHaveBeenCalledWith(T_ID);
  });

  it("500s when the list fails", async () => {
    mockListWinners.mockResolvedValue({
      ok: false,
      error: { message: "boom" },
    });
    const res = await GET(new NextRequest(url), params);
    expect(res.status).toBe(500);
  });
});

describe("DELETE winners/[winnerId]", () => {
  it("removes the winner through remove_tournament_winner", async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    const res = await remove();
    expect(res.status).toBe(200);
    expect(mockHasPermission).toHaveBeenCalledWith(
      USER_ID,
      ORG_ID,
      "tournament.edit",
    );
    expect(mockRpc).toHaveBeenCalledWith("remove_tournament_winner", {
      p_tournament_id: T_ID,
      p_winner_id: ROW_ID,
    });
  });

  it("refuses once the results are final", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "TOURNAMENT_WINNER_NOT_ALLOWED: results_final",
      },
    });
    const res = await remove();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe(
      "The results are final. Contact support if one of them is wrong.",
    );
  });

  it("404s a winner that isn't this tournament's", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "missing" },
    });
    const res = await remove();
    expect(res.status).toBe(404);
  });

  it("400s a malformed id", async () => {
    const res = await remove("nope");
    expect(res.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
