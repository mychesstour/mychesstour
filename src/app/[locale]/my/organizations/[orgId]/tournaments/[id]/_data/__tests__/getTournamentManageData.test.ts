import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  builders,
  mockFrom,
  mockUserFrom,
  mockRpc,
  mockGetAuthClaims,
  mockHasGlobal,
  mockHasOrg,
} = vi.hoisted(() => {
    function makeBuilder() {
      const b: Record<string, unknown> & {
        result: { data: unknown; error: unknown; count?: number };
      } = { result: { data: null, error: null } };
      for (const m of ["select", "eq", "neq", "in", "is", "order", "single", "limit"]) {
        b[m] = vi.fn(() => b);
      }
      b.then = (
        onfulfilled: (v: unknown) => unknown,
        onrejected?: (r: unknown) => unknown,
      ) => Promise.resolve(b.result).then(onfulfilled, onrejected);
      return b;
    }

    const builders = {
      organizations: makeBuilder(),
      organization_staff: makeBuilder(),
      tournaments: makeBuilder(),
      registrations: makeBuilder(),
      users: makeBuilder(),
      players: makeBuilder(),
      tournament_cancellation_requests: makeBuilder(),
      checkout_attempts: makeBuilder(),
      refunds: makeBuilder(),
    };

    return {
      builders,
      mockFrom: vi.fn((table: keyof typeof builders) => builders[table]),
      mockUserFrom: vi.fn((table: keyof typeof builders) => builders[table]),
      mockRpc: vi.fn().mockResolvedValue({ data: [], error: null }),
      mockGetAuthClaims: vi.fn(),
      mockHasGlobal: vi.fn(),
      mockHasOrg: vi.fn(),
    };
  });

vi.mock("@/services/reschedules/manage", () => ({
  loadManageReschedule: vi
    .fn()
    .mockResolvedValue({ data: { pending: null, approved: null } }),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn(async () => ({ from: mockUserFrom })),
}));

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockGetAuthClaims,
  hasGlobalPermission: mockHasGlobal,
  hasOrgPermission: mockHasOrg,
}));

import {
  getAdminTournamentManageData,
  getTournamentManageData,
} from "../getTournamentManageData";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";

const DRAFT_TOURNAMENT = {
  id: TOUR_ID,
  name: "Draft Open",
  description: null,
  status: "draft",
  start_date: "2026-12-01",
  end_date: "2026-12-02",
  registration_deadline: null,
  registration_closed_at: null,
  venue_name: "KL Convention Centre",
  venue_state: "W.P. Kuala Lumpur",
  venue_city: null,
  venue_country: "MY",
  timezone: "Asia/Kuala_Lumpur",
  format: { type: "rapid", system: "swiss", rounds: 7 },
  time_control: null,
  is_fide_rated: false,
  is_national_rated: false,
  max_participants: 64,
  entry_fees: null,
  prizes: null,
  max_rating: null,
  min_age: null,
  max_age: null,
  age_cutoff: null,
  nationality: null,
  gender: null,
  organization_id: ORG_ID,
  organization: { name: "KL Chess Club" },
  details: {
    commission_rate: null,
    commission_min_cents: null,
    beneficiary_organization_id: null,
    beneficiary_accepted_at: null,
    beneficiary: null,
  },
};

function eqCalls(table: keyof typeof builders) {
  return (builders[table].eq as ReturnType<typeof vi.fn>).mock.calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const b of Object.values(builders)) {
    b.result = { data: null, error: null };
  }
  builders.tournaments.result = { data: DRAFT_TOURNAMENT, error: null };
  builders.registrations.result = { data: [], error: null };
  builders.tournament_cancellation_requests.result = {
    data: null,
    error: null,
    count: 0,
  };
  builders.checkout_attempts.result = { data: null, error: null, count: 0 };
  builders.refunds.result = { data: [], error: null };
  mockGetAuthClaims.mockResolvedValue({ id: USER_ID });
  mockHasGlobal.mockResolvedValue(true);
  mockHasOrg.mockResolvedValue(true);
});

function asOrgOwner() {
  builders.organizations.result = {
    data: { id: ORG_ID, approved_at: "2026-01-01T00:00:00Z" },
    error: null,
  };
  builders.organization_staff.result = {
    data: { roles: { name: "owner" } },
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("getAdminTournamentManageData", () => {
  it("rejects a malformed tournament id", async () => {
    const result = await getAdminTournamentManageData("not-a-uuid");
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("requires authentication", async () => {
    mockGetAuthClaims.mockResolvedValue(null);
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("refuses a user without platform.tournament.read before reading anything", async () => {
    mockHasGlobal.mockResolvedValue(false);
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(mockHasGlobal).toHaveBeenCalledWith("platform.tournament.read");
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("loads a draft tournament of any org without an org membership check", async () => {
    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.tournament.status).toBe("draft");
    expect(result.data.tournament.organization).toEqual({
      id: ORG_ID,
      name: "KL Chess Club",
    });
    expect(mockFrom).not.toHaveBeenCalledWith("organization_staff");
    expect(eqCalls("tournaments")).toEqual([["id", TOUR_ID]]);
  });

  it("returns 404 when the tournament does not exist", async () => {
    builders.tournaments.result = {
      data: null,
      error: { code: "PGRST116", message: "no rows" },
    };
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result).toMatchObject({ ok: false, status: 404 });
  });
});

describe("the tournament and its private details", () => {
  it.each([
    ["organizer", () => getTournamentManageData(ORG_ID, TOUR_ID)],
    ["platform admin", () => getAdminTournamentManageData(TOUR_ID)],
  ])("are read with the %s's own access", async (_label, load) => {
    builders.organizations.result = {
      data: { id: ORG_ID, approved_at: "2026-01-01T00:00:00Z" },
      error: null,
    };
    expect((await load()).ok).toBe(true);
    expect(mockUserFrom).toHaveBeenCalledWith("tournaments");
    expect(mockFrom).not.toHaveBeenCalledWith("tournaments");
  });
});

describe("commission_rate", () => {
  it("is null on a draft, whose rate isn't fixed yet", async () => {
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.tournament.commission_rate).toBeNull();
  });

  it("is the rate fixed when the tournament was published, as a number, with its minimum", async () => {
    builders.tournaments.result = {
      data: {
        ...DRAFT_TOURNAMENT,
        status: "published",
        details: {
          ...DRAFT_TOURNAMENT.details,
          commission_rate: "7.50",
          commission_min_cents: 200,
        },
      },
      error: null,
    };
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.tournament.commission_rate).toBe(7.5);
    expect(result.ok && result.data.tournament.commission_min_cents).toBe(200);
  });

  it("reads the nominated beneficiary from the details row", async () => {
    builders.tournaments.result = {
      data: {
        ...DRAFT_TOURNAMENT,
        details: {
          ...DRAFT_TOURNAMENT.details,
          beneficiary_organization_id: "dddddddd-0000-0000-0000-000000000001",
          beneficiary_accepted_at: "2026-12-01T00:00:00Z",
          beneficiary: { name: "State Association" },
        },
      },
      error: null,
    };
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.tournament.beneficiary).toEqual({
      organization_id: "dddddddd-0000-0000-0000-000000000001",
      name: "State Association",
      accepted: true,
    });
  });

  it("returns the schedule in its stored order", async () => {
    builders.tournaments.result = {
      data: {
        ...DRAFT_TOURNAMENT,
        schedule: [
          { title: "Round 2", starts_at: "b1", ends_at: "b2", sort_order: 1 },
          { title: "Round 1", starts_at: "a1", ends_at: "a2", sort_order: 0 },
        ],
      },
      error: null,
    };
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.tournament.schedule).toEqual([
      { title: "Round 1", starts_at: "a1", ends_at: "a2" },
      { title: "Round 2", starts_at: "b1", ends_at: "b2" },
    ]);
  });

  it("has an empty schedule when none was added", async () => {
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.tournament.schedule).toEqual([]);
  });
});

describe("getTournamentManageData", () => {
  it("still scopes the tournament read to the manager's organization", async () => {
    builders.organizations.result = {
      data: { id: ORG_ID, approved_at: "2026-01-01T00:00:00Z" },
      error: null,
    };
    builders.organization_staff.result = {
      data: { roles: { name: "owner" } },
      error: null,
    };

    const result = await getTournamentManageData(ORG_ID, TOUR_ID);

    expect(result.ok).toBe(true);
    expect(mockHasGlobal).not.toHaveBeenCalled();
    expect(eqCalls("tournaments")).toEqual([
      ["id", TOUR_ID],
      ["organization_id", ORG_ID],
    ]);
  });
});

describe("hasPaidRegistration", () => {
  it("is false when no registration payment has settled", async () => {
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result.ok && result.data.hasPaidRegistration).toBe(false);
  });

  // A refunded registration is forfeited, so nobody is confirmed, but its
  // checkout attempt stays 'paid' and the API still locks the paid-stage fields.
  it("is true for a paid registration that is no longer confirmed", async () => {
    builders.registrations.result = { data: [], error: null };
    builders.checkout_attempts.result = { data: null, error: null, count: 1 };

    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.stats.confirmed).toBe(0);
    expect(result.data.hasPaidRegistration).toBe(true);
    expect(eqCalls("checkout_attempts")).toEqual([
      ["tournament_id", TOUR_ID],
      ["status", "paid"],
    ]);
  });

  it("fails the load rather than guess when the check fails", async () => {
    builders.checkout_attempts.result = {
      data: null,
      error: { message: "db down" },
    };
    const result = await getAdminTournamentManageData(TOUR_ID);
    expect(result).toMatchObject({ ok: false, status: 500 });
  });
});

describe("refunds", () => {
  const REG_ID = "dddddddd-0000-0000-0000-000000000001";

  it("lists the tournament's live refunds with player names and state", async () => {
    asOrgOwner();
    builders.registrations.result = {
      data: [
        {
          id: REG_ID,
          player_id: USER_ID,
          player: { first_name: "Farid", last_name: "Zain" },
          fee: { tier: "standard" },
          status: "confirmed",
          created_at: "2026-11-01T00:00:00Z",
        },
      ],
      error: null,
    };
    builders.refunds.result = {
      data: [
        {
          id: 1,
          registration_id: REG_ID,
          registration: { player: null },
          amount_cents: 5500,
          note: null,
          created_at: "2026-11-10T00:00:00Z",
          checkout_refund: {
            processed_at: null,
            failed_at: "2026-11-10T01:00:00Z",
          },
        },
        {
          id: 2,
          registration_id: "dddddddd-0000-0000-0000-000000000002",
          registration: {
            player: { first_name: "Aina", last_name: "Ahmad" },
          },
          amount_cents: 4000,
          note: "Fee set too high",
          created_at: "2026-11-10T00:00:00Z",
          checkout_refund: {
            processed_at: "2026-11-11T00:00:00Z",
            failed_at: null,
          },
        },
        {
          id: 3,
          registration_id: "dddddddd-0000-0000-0000-000000000003",
          registration: { player: null },
          amount_cents: 3000,
          note: null,
          created_at: "2026-11-10T00:00:00Z",
          checkout_refund: { processed_at: null, failed_at: null },
        },
      ],
      error: null,
    };

    const result = await getTournamentManageData(ORG_ID, TOUR_ID);

    expect(mockHasOrg).toHaveBeenCalledWith(ORG_ID, "refund.read");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.refunds).toEqual([
      expect.objectContaining({ id: 1, player_name: "Farid Zain", amount_cents: 5500, state: "failed" }),
      expect.objectContaining({ id: 2, player_name: "Aina Ahmad", state: "refunded", note: "Fee set too high" }),
      expect.objectContaining({ id: 3, player_name: "Player", state: "processing" }),
    ]);
    expect(eqCalls("refunds")).toEqual([["registration.tournament_id", TOUR_ID]]);
  });

  it("hides refunds from a manager without refund.read", async () => {
    asOrgOwner();
    mockHasOrg.mockImplementation((_org: string, key: string) =>
      Promise.resolve(key !== "refund.read"),
    );

    const result = await getTournamentManageData(ORG_ID, TOUR_ID);

    expect(result.ok && result.data.refunds).toBeNull();
    expect(mockFrom).not.toHaveBeenCalledWith("refunds");
  });

  it("shows refunds to a platform admin", async () => {
    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(result.ok && result.data.refunds).toEqual([]);
    expect(mockHasOrg).not.toHaveBeenCalled();
  });

  it("fails the load when refunds can't be read", async () => {
    builders.refunds.result = { data: null, error: { message: "db down" } };
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(result).toMatchObject({ ok: false, status: 500 });
  });
});

describe("chargebacks", () => {
  const CHARGEBACK = {
    id: 1,
    status: "open",
    tournament_id: TOUR_ID,
    tournament_name: "T",
    organization_name: "O",
    payer_name: "Payer",
    player_names: ["Ahmad Ali"],
    amount_cents: 10000,
    booked_cents: 10000,
    organizer_loss_cents: 9200,
    payment_method: "visa",
    opened_at: "2099-08-10T02:00:00Z",
    resolved_at: null,
    shortfall_cents: 0,
  };

  afterEach(() => {
    mockRpc.mockReset();
    mockRpc.mockResolvedValue({ data: [], error: null });
  });

  function answerChargebacks(result: { data: unknown; error: unknown }) {
    mockRpc.mockImplementation((fn: string) =>
      Promise.resolve(fn === "list_chargebacks" ? result : { data: [], error: null }),
    );
  }

  it("lists the tournament's registration chargebacks, at what was booked", async () => {
    answerChargebacks({
      data: [
        CHARGEBACK,
        { ...CHARGEBACK, id: 2, booked_cents: 0, amount_cents: 4500 },
      ],
      error: null,
    });

    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(mockRpc).toHaveBeenCalledWith("list_chargebacks", {
      p_tournament_id: TOUR_ID,
    });
    expect(result.ok && result.data.chargebacks).toEqual([
      {
        id: 1,
        player_names: ["Ahmad Ali"],
        amount_cents: 10000,
        status: "open",
        opened_at: "2099-08-10T02:00:00Z",
        shortfall_cents: 0,
      },
      {
        id: 2,
        player_names: ["Ahmad Ali"],
        amount_cents: 4500,
        status: "open",
        opened_at: "2099-08-10T02:00:00Z",
        shortfall_cents: 0,
      },
    ]);
  });

  it("hides them from a manager without chargeback.read", async () => {
    asOrgOwner();
    mockHasOrg.mockImplementation((_org: string, key: string) =>
      Promise.resolve(key !== "chargeback.read"),
    );

    const result = await getTournamentManageData(ORG_ID, TOUR_ID);

    expect(result.ok && result.data.chargebacks).toBeNull();
    expect(result.ok && result.data.refunds).not.toBeNull();
    expect(mockRpc).not.toHaveBeenCalledWith("list_chargebacks", expect.anything());
  });

  it("shows them to a manager with chargeback.read but not refund.read", async () => {
    asOrgOwner();
    mockHasOrg.mockImplementation((_org: string, key: string) =>
      Promise.resolve(key !== "refund.read"),
    );

    const result = await getTournamentManageData(ORG_ID, TOUR_ID);

    expect(mockHasOrg).toHaveBeenCalledWith(ORG_ID, "chargeback.read");
    expect(result.ok && result.data.refunds).toBeNull();
    expect(mockRpc).toHaveBeenCalledWith("list_chargebacks", {
      p_tournament_id: TOUR_ID,
    });
  });

  it("asks the admin's platform.chargeback.read", async () => {
    await getAdminTournamentManageData(TOUR_ID);

    expect(mockHasGlobal).toHaveBeenCalledWith("platform.chargeback.read");
  });

  it("fails the load when they can't be read", async () => {
    answerChargebacks({ data: null, error: { message: "db down" } });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await getAdminTournamentManageData(TOUR_ID);

    expect(result).toMatchObject({ ok: false, status: 500 });
  });
});
