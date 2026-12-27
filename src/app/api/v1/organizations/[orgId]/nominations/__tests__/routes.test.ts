import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { runAfterCallbacks } from "@/test/after";
import { getTodayInTimeZone } from "@/lib/tournaments/datetime";

// One file for the three nomination routes: they share a gate and an error mapping.

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockFrom,
  mockRpc,
  mockUserRpc,
  mockGetClaims,
  mockHasPermission,
  mockNotifyNominated,
  mockNotifyResponded,
  tables,
  eqCalls,
  ilikeCalls,
} = vi.hoisted(() => {
    const tables: Record<string, Array<{ data: unknown; error: unknown }>> = {};
    const eqCalls: Array<[string, unknown]> = [];
    const ilikeCalls: Array<[string, unknown]> = [];

    function makeBuilder(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "is", "in", "maybeSingle", "order", "limit", "not"]) {
        b[m] = vi.fn(() => b);
      }
      b.eq = vi.fn((col: string, val: unknown) => {
        eqCalls.push([col, val]);
        return b;
      });
      b.ilike = vi.fn((col: string, val: unknown) => {
        ilikeCalls.push([col, val]);
        return b;
      });
      b.then = (
        onfulfilled: (v: unknown) => unknown,
        onrejected?: (r: unknown) => unknown,
      ) =>
        Promise.resolve(tables[table]?.shift() ?? { data: null, error: null }).then(
          onfulfilled,
          onrejected,
        );
      return b;
    }

    return {
      tables,
      eqCalls,
      ilikeCalls,
      mockFrom: vi.fn((table: string) => makeBuilder(table)),
      mockRpc: vi.fn(),
      mockUserRpc: vi.fn((fn: string, args: unknown) => {
        void args;
        return makeBuilder(fn);
      }),
      mockGetClaims: vi.fn(),
      mockHasPermission: vi.fn(),
      mockNotifyNominated: vi.fn(),
      mockNotifyResponded: vi.fn(),
    };
  });

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockFrom, rpc: mockUserRpc })),
}));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetClaims,
  hasOrgPermission: mockHasPermission,
}));
vi.mock("@/services/payouts/notify", () => ({
  notifyBeneficiaryNominated: mockNotifyNominated,
  notifyNominationResponded: mockNotifyResponded,
}));

import { GET as listNominations } from "../route";
import { DELETE as declineNomination, POST as acceptNomination } from "../[tournamentId]/route";
import { PUT as nominate } from "../../tournaments/[id]/beneficiary/route";
import { hitWindow } from "@/services/rate-limit/window";
import { GET as searchOrgs } from "../../../search/route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const NOMINEE = "bbbbbbbb-0000-4000-8000-000000000002";
const T_ID = "cccccccc-0000-4000-8000-000000000001";
const URL_BASE = "http://localhost/api/v1/organizations";

// The venue's today, which is what the date stages are read against.
const TZ = "Asia/Kuala_Lumpur";
const TODAY = getTodayInTimeZone(TZ);

/** A tournament row as the routes read it, upcoming unless overridden. */
function tournamentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: T_ID,
    status: "published",
    start_date: "2099-12-01",
    end_date: "2099-12-02",
    timezone: TZ,
    ...overrides,
  };
}

function nominationRow(overrides: Record<string, unknown> = {}) {
  const { id, ...tournament } = tournamentRow();
  return {
    tournament_id: id,
    tournament_name: "KL Open",
    organizing_organization: "KL Chess",
    pending: true,
    ...tournament,
    ...overrides,
  };
}

const STARTED = { start_date: TODAY, end_date: "2099-12-02" };
const ENDED = { start_date: "2020-01-01", end_date: "2020-01-02" };

const callList = () =>
  listNominations(new NextRequest(`${URL_BASE}/${ORG_ID}/nominations`), {
    params: Promise.resolve({ orgId: ORG_ID }),
  });

const callAccept = (tournamentId = T_ID) =>
  acceptNomination(
    new NextRequest(`${URL_BASE}/${ORG_ID}/nominations/${tournamentId}`, { method: "POST" }),
    { params: Promise.resolve({ orgId: ORG_ID, tournamentId }) },
  );

const callDecline = (tournamentId = T_ID) =>
  declineNomination(
    new NextRequest(`${URL_BASE}/${ORG_ID}/nominations/${tournamentId}`, { method: "DELETE" }),
    { params: Promise.resolve({ orgId: ORG_ID, tournamentId }) },
  );

const callNominate = (body: unknown, id = T_ID) =>
  nominate(
    new NextRequest(`${URL_BASE}/${ORG_ID}/tournaments/${id}/beneficiary`, {
      method: "PUT",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ orgId: ORG_ID, id }) },
  );

const callSearch = (q: string) =>
  searchOrgs(new NextRequest(`${URL_BASE}/search?q=${encodeURIComponent(q)}`));

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  eqCalls.length = 0;
  ilikeCalls.length = 0;
  mockGetClaims.mockResolvedValue({ id: USER_ID });
  mockHasPermission.mockResolvedValue(true);
  mockRpc.mockResolvedValue({ data: { tournament_id: T_ID }, error: null });
  tables.organizations = [{ data: { id: ORG_ID, approved_at: "2026-01-01T00:00:00Z" }, error: null }];
  tables.tournaments = [{ data: tournamentRow(), error: null }];
  tables.list_payout_nominations = [{ data: nominationRow(), error: null }];
});

// ---------------------------------------------------------------------------
// The shared gate
// ---------------------------------------------------------------------------

describe.each([
  ["list", () => callList()],
  ["accept", () => callAccept()],
  ["decline", () => callDecline()],
  ["nominate", () => callNominate({ beneficiary_organization_id: NOMINEE })],
])("%s gate", (_label, call) => {
  it("401s without a session", async () => {
    mockGetClaims.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("requires the nominate or respond permission", async () => {
    mockHasPermission.mockResolvedValue(false);
    expect((await call()).status).toBe(403);
    expect(mockHasPermission).toHaveBeenCalledWith(
      ORG_ID,
      _label === "nominate" ? "payout.beneficiary.nominate" : "payout.beneficiary.respond",
    );
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// PUT beneficiary
// ---------------------------------------------------------------------------

describe("PUT .../beneficiary", () => {
  it("nominates, passing the acting user", async () => {
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith("nominate_payout_beneficiary", {
      p_tournament_id: T_ID,
      p_beneficiary_org_id: NOMINEE,
      p_user_id: USER_ID,
    });
  });

  it("429s once the nominator is over the limit, nominating no one", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(900);
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });

    expect(hitWindow).toHaveBeenCalledWith(
      `development:ratelimit:payoutNomination:user:${USER_ID}`,
      20,
      3600,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("900");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("emails the nominee", async () => {
    await callNominate({ beneficiary_organization_id: NOMINEE });
    await runAfterCallbacks();
    expect(mockNotifyNominated).toHaveBeenCalledWith(T_ID, NOMINEE);
  });

  it("withdraws with null", async () => {
    await callNominate({ beneficiary_organization_id: null });
    expect(mockRpc.mock.calls[0][1].p_beneficiary_org_id).toBeNull();
    await runAfterCallbacks();
    expect(mockNotifyNominated).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{nope"],
    ["a missing field", {}],
    ["a malformed id", { beneficiary_organization_id: "nope" }],
  ])("400s on %s", async (_label, body) => {
    expect((await callNominate(body)).status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("400s on a malformed tournament id", async () => {
    const res = await callNominate({ beneficiary_organization_id: NOMINEE }, "nope");
    expect(res.status).toBe(400);
  });

  it("500s when the tournament lookup fails", async () => {
    tables.tournaments = [{ data: null, error: { message: "db down" } }];
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(500);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("404s on another organization's tournament", async () => {
    tables.tournaments = [{ data: null, error: null }];
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(404);
    expect(eqCalls).toContainEqual(["organization_id", ORG_ID]);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["started", STARTED, /has started/i],
    ["ended", ENDED, /has ended/i],
  ])("409s once the tournament has %s", async (_label, dates, expected) => {
    tables.tournaments = [{ data: tournamentRow(dates), error: null }];
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(expected);
    expect(mockRpc).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotifyNominated).not.toHaveBeenCalled();
  });

  it("409s a withdrawal once the tournament has started", async () => {
    tables.tournaments = [{ data: tournamentRow(STARTED), error: null }];
    const res = await callNominate({ beneficiary_organization_id: null });
    expect(res.status).toBe(409);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("leaves a draft's placeholder dates out of it", async () => {
    tables.tournaments = [
      { data: tournamentRow({ status: "draft", ...ENDED }), error: null },
    ];
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(200);
  });

  it.each([
    ["42501", "NOMINATION_FORBIDDEN: x", 403, /owner/i],
    ["P0001", "NOMINEE_INELIGIBLE: bank_account_not_verified", 409, /verified payout bank/i],
    ["P0001", "NOMINATION_SELF: x", 409, /cannot nominate itself/i],
    ["P0001", "NOMINATION_CLOSED: x", 409, /cancelled/i],
    ["P0001", "tournament x has paid registrations; these fields are locked: beneficiary_organization_id", 409, /locked once a player has paid/i],
    ["P0001", "SOME_NEW_SENTINEL: internal detail", 409, /^This nomination can't be changed right now$/],
    ["P0002", "tournament x not found", 404, /not found/i],
    ["40001", "serialization failure", 500, /^Something went wrong on our end/],
  ])("maps %s %s to %i", async (code, message, status, expected) => {
    mockRpc.mockResolvedValue({ data: null, error: { code, message } });
    const res = await callNominate({ beneficiary_organization_id: NOMINEE });
    expect(res.status).toBe(status);
    expect((await res.json()).error.message).toMatch(expected);
    await runAfterCallbacks();
    expect(mockNotifyNominated).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Nominations
// ---------------------------------------------------------------------------

describe("GET .../nominations", () => {
  const listed = {
    tournament_id: T_ID,
    tournament_name: "KL Open",
    start_date: "2099-12-01",
    organizing_organization: "KL Chess",
  };

  it("lists what is waiting on this organization, with the user's own access", async () => {
    tables.list_payout_nominations = [{ data: [nominationRow()], error: null }];
    const res = await callList();
    expect(res.status).toBe(200);
    expect(mockUserRpc).toHaveBeenCalledWith("list_payout_nominations", {
      p_org_id: ORG_ID,
    });
    expect(eqCalls).toContainEqual(["pending", true]);
    expect((await res.json()).data).toEqual([listed]);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalledWith("tournaments");
  });

  it("leaves out nominations for tournaments that have started or ended", async () => {
    tables.list_payout_nominations = [
      {
        data: [
          nominationRow(),
          nominationRow({ tournament_id: "cccccccc-0000-4000-8000-000000000002", ...STARTED }),
          nominationRow({ tournament_id: "cccccccc-0000-4000-8000-000000000003", ...ENDED }),
        ],
        error: null,
      },
    ];
    const res = await callList();
    expect((await res.json()).data).toEqual([listed]);
  });

  it("treats a null list as empty", async () => {
    tables.list_payout_nominations = [{ data: null, error: null }];
    const res = await callList();
    expect((await res.json()).data).toEqual([]);
  });

  it("500s when the list fails", async () => {
    tables.list_payout_nominations = [{ data: null, error: { message: "db down" } }];
    expect((await callList()).status).toBe(500);
  });
});

describe.each([
  ["accept", () => callAccept()],
  ["decline", () => callDecline()],
])("%s once the tournament has started", (_label, call) => {
  it.each([
    ["started", STARTED, /has started/i],
    ["ended", ENDED, /has ended/i],
  ])("409s when it has %s", async (_when, dates, expected) => {
    tables.list_payout_nominations = [{ data: nominationRow(dates), error: null }];
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(expected);
    expect(mockRpc).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockNotifyResponded).not.toHaveBeenCalled();
  });

  it("500s when the nomination lookup fails", async () => {
    tables.list_payout_nominations = [{ data: null, error: { message: "db down" } }];
    expect((await call()).status).toBe(500);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("goes through before the start date", async () => {
    expect((await call()).status).toBe(200);
    expect(mockRpc).toHaveBeenCalled();
  });
});

describe("POST .../nominations/[tournamentId]", () => {
  it("accepts on behalf of the nominee", async () => {
    const res = await callAccept();
    expect(res.status).toBe(200);
    expect(mockUserRpc).toHaveBeenCalledWith("list_payout_nominations", { p_org_id: ORG_ID });
    expect(eqCalls).toContainEqual(["tournament_id", T_ID]);
    expect(mockFrom).not.toHaveBeenCalledWith("tournaments");
    expect(mockRpc).toHaveBeenCalledWith("accept_payout_nomination", {
      p_tournament_id: T_ID,
      p_user_id: USER_ID,
    });
  });

  it("emails the organizer that the nomination was accepted", async () => {
    mockRpc.mockResolvedValue({ data: { already_accepted: false }, error: null });
    await callAccept();
    await runAfterCallbacks();
    expect(mockNotifyResponded).toHaveBeenCalledWith(T_ID, ORG_ID, true);
  });

  it("emails no one for a repeated accept", async () => {
    mockRpc.mockResolvedValue({ data: { already_accepted: true }, error: null });
    expect((await callAccept()).status).toBe(200);
    await runAfterCallbacks();
    expect(mockNotifyResponded).not.toHaveBeenCalled();
  });

  it("400s on a malformed tournament id", async () => {
    expect((await callAccept("nope")).status).toBe(400);
  });

  it("404s when the tournament doesn't nominate this organization", async () => {
    tables.list_payout_nominations = [{ data: null, error: null }];
    expect((await callAccept()).status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("409s once a player has paid", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "these fields are locked: beneficiary_accepted_at" },
    });
    expect((await callAccept()).status).toBe(409);
    await runAfterCallbacks();
    expect(mockNotifyResponded).not.toHaveBeenCalled();
  });
});

describe("DELETE .../nominations/[tournamentId]", () => {
  it("declines on behalf of the nominee", async () => {
    const res = await callDecline();
    expect(res.status).toBe(200);
    expect(mockUserRpc).toHaveBeenCalledWith("list_payout_nominations", { p_org_id: ORG_ID });
    expect(eqCalls).toContainEqual(["tournament_id", T_ID]);
    expect(mockFrom).not.toHaveBeenCalledWith("tournaments");
    expect(mockRpc).toHaveBeenCalledWith("decline_payout_nomination", {
      p_tournament_id: T_ID,
      p_user_id: USER_ID,
    });
    await runAfterCallbacks();
    expect(mockNotifyResponded).toHaveBeenCalledWith(T_ID, ORG_ID, false);
  });

  it("400s on a malformed tournament id", async () => {
    expect((await callDecline("nope")).status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("404s when the tournament doesn't nominate this organization", async () => {
    tables.list_payout_nominations = [{ data: null, error: null }];
    expect((await callDecline()).status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("409s with a pointer to the organizer once the nomination is accepted", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "NOMINATION_ACCEPTED: an accepted nomination can only be withdrawn by the organizer" },
    });
    const res = await callDecline();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/ask the organizer/i);
    await runAfterCallbacks();
    expect(mockNotifyResponded).not.toHaveBeenCalled();
  });

  it("409s once a player has paid", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "these fields are locked: beneficiary_organization_id" },
    });
    expect((await callDecline()).status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe("GET /organizations/search", () => {
  it("401s without a session", async () => {
    mockGetClaims.mockResolvedValue(null);
    expect((await callSearch("chess")).status).toBe(401);
  });

  it("returns nothing for a query too short to mean anything", async () => {
    const res = await callSearch("c");
    expect((await res.json()).data).toEqual([]);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("searches approved organizations only", async () => {
    const rows = [{ id: NOMINEE, name: "Penang Chess" }];
    tables.organizations = [{ data: rows, error: null }];
    const res = await callSearch("chess");
    expect((await res.json()).data).toEqual(rows);
    const builder = mockFrom.mock.results[0].value as { not: ReturnType<typeof vi.fn> };
    expect(builder.not).toHaveBeenCalledWith("approved_at", "is", null);
    expect(ilikeCalls[0]).toEqual(["name", "%chess%"]);
  });

  it("treats ILIKE wildcards in the query literally", async () => {
    tables.organizations = [{ data: [], error: null }];
    await callSearch("100%_");
    expect(ilikeCalls[0][1]).toBe("%100\\%\\_%");
  });

  it("500s when the search fails", async () => {
    tables.organizations = [{ data: null, error: { message: "db down" } }];
    expect((await callSearch("chess")).status).toBe(500);
  });
});
