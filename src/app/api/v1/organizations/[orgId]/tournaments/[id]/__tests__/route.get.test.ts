import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockOrgBuilder,
  mockMembershipBuilder,
  mockTournamentBuilder,
  mockRegistrationsBuilder,
  mockFrom,
  mockRpc,
  mockGetClaims,
} = vi.hoisted(() => {
  function makeBuilder(finalResult: {
    data?: unknown;
    count?: unknown;
    error?: unknown;
  }) {
    const b: Record<string, unknown> = {};
    for (const m of [
      "select",
      "eq",
      "neq",
      "in",
      "is",
      "order",
      "limit",
      "single",
      "maybeSingle",
      "insert",
      "update",
    ]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) => Promise.resolve(finalResult).then(onfulfilled, onrejected);
    return b;
  }

  const mockOrgBuilder = makeBuilder({ data: null, error: null });
  const mockMembershipBuilder = makeBuilder({ data: null, error: null });
  const mockTournamentBuilder = makeBuilder({ data: null, error: null });
  const mockRegistrationsBuilder = makeBuilder({ data: null, error: null });
  const mockRefundsBuilder = makeBuilder({ data: [], error: null });

  const mockFrom = vi.fn((table: string) => {
    switch (table) {
      case "organizations":
        return mockOrgBuilder;
      case "organization_memberships":
        return mockMembershipBuilder;
      case "tournaments":
        return mockTournamentBuilder;
      case "registrations":
        return mockRegistrationsBuilder;
      case "refunds":
        return mockRefundsBuilder;
      default:
        return mockOrgBuilder;
    }
  });

  const mockGetClaims = vi.fn();
  // The manage data loader runs a lazy expiry sweep (rpc) before listing.
  const mockRpc = vi.fn().mockResolvedValue({ data: [], error: null });

  return {
    mockOrgBuilder,
    mockMembershipBuilder,
    mockTournamentBuilder,
    mockRegistrationsBuilder,
    mockFrom,
    mockRpc,
    mockGetClaims,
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
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    // has_org_permission, for the refund.manage gate on the refunds list.
    rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
  }),
}));

const { mockSyncFunding, mockLoadPool } = vi.hoisted(() => ({
  mockSyncFunding: vi.fn(),
  mockLoadPool: vi.fn(),
}));
vi.mock("@/services/prizes/funding-requests", () => ({
  syncPrizeFundingRequests: mockSyncFunding,
}));
vi.mock("@/services/prizes/pool", () => ({ loadPrizePoolPosition: mockLoadPool }));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

import { GET } from "../route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";
const MEMBER_USER_ID = "aaaaaaaa-0000-0000-0000-000000000002";

const APPROVED_ORG = {
  id: ORG_ID,
  approval_status: "approved",
  created_by: USER_ID,
};

const TOURNAMENT_DATA = {
  id: TOUR_ID,
  name: "Test Tournament",
  description: null,
  status: "published",
  start_date: "2026-09-01",
  end_date: "2026-09-02",
  registration_deadline: "2026-08-25T23:59:59Z",
  venue_name: "KL Convention Centre",
  venue_state: "W.P. Kuala Lumpur",
  venue_address: "Jalan Pinang",
  format_type: "rapid",
  rounds: 7,
  pairing_system: "swiss",
  base_minutes: 15,
  increment_seconds: 10,
  delay_seconds: 0,
  is_fide_rated: true,
  is_mcf_rated: false,
  max_participants: 64,
  entry_fees: { standard: { amount_cents: 5000 } },
  prizes: null,
  restrictions: null,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setResult(
  builder: Record<string, unknown>,
  data: unknown,
  error: unknown = null,
) {
  builder.then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ data, error }).then(onfulfilled, onrejected);
}

function setUser(id = USER_ID) {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: id } },
    error: null,
  });
}

function setNoUser() {
  mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
}

function makeRequest(orgId = ORG_ID, id = TOUR_ID): NextRequest {
  return new NextRequest(
    `http://localhost/api/v1/organizations/${orgId}/tournaments/${id}`,
    { method: "GET" },
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  setUser();
  setResult(mockOrgBuilder, APPROVED_ORG);
  setResult(mockMembershipBuilder, { roles: { name: "owner" } });
  setResult(mockTournamentBuilder, TOURNAMENT_DATA);
  setResult(mockRegistrationsBuilder, []);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/organizations/[orgId]/tournaments/[id]", () => {
  describe("input validation", () => {
    it("returns 400 for invalid orgId format", async () => {
      const res = await GET(makeRequest("not-a-uuid"), {
        params: Promise.resolve({ orgId: "not-a-uuid", id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 for invalid tournament ID format", async () => {
      const res = await GET(makeRequest(ORG_ID, "not-a-uuid"), {
        params: Promise.resolve({ orgId: ORG_ID, id: "not-a-uuid" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("authentication", () => {
    it("returns 401 when not authenticated", async () => {
      setNoUser();
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe("UNAUTHORIZED");
    });
  });

  describe("organization checks", () => {
    it("returns 404 when organization does not exist", async () => {
      setResult(mockOrgBuilder, null, {
        code: "PGRST116",
        message: "Not found",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 500 when org query fails with a generic DB error", async () => {
      setResult(mockOrgBuilder, null, {
        code: "DB_ERROR",
        message: "Connection failed",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });

    it("returns 403 when organization is not approved", async () => {
      setResult(mockOrgBuilder, {
        ...APPROVED_ORG,
        approval_status: "pending",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("permission checks", () => {
    it("allows the org creator to view a tournament", async () => {
      setUser(USER_ID);
      setResult(mockOrgBuilder, { ...APPROVED_ORG, created_by: USER_ID });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
    });

    it("allows an org admin member to view a tournament", async () => {
      setUser(MEMBER_USER_ID);
      setResult(mockOrgBuilder, { ...APPROVED_ORG, created_by: USER_ID });
      setResult(mockMembershipBuilder, { roles: { name: "admin" } });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
    });

    it("returns 403 for a non-member user", async () => {
      setUser(MEMBER_USER_ID);
      setResult(mockOrgBuilder, { ...APPROVED_ORG, created_by: USER_ID });
      setResult(mockMembershipBuilder, null, {
        code: "PGRST116",
        message: "Not found",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(403);
    });

    it("returns 403 for a member-role user", async () => {
      setUser(MEMBER_USER_ID);
      setResult(mockOrgBuilder, { ...APPROVED_ORG, created_by: USER_ID });
      setResult(mockMembershipBuilder, { roles: { name: "member" } });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(403);
    });
  });

  describe("tournament fetch", () => {
    it("returns 404 when tournament does not exist", async () => {
      setResult(mockTournamentBuilder, null, {
        code: "PGRST116",
        message: "Not found",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 500 when tournament query fails with a generic DB error", async () => {
      setResult(mockTournamentBuilder, null, {
        code: "DB_ERROR",
        message: "Connection timeout",
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });
  });

  describe("registrations query", () => {
    it("returns 500 when registrations query fails", async () => {
      setResult(mockRegistrationsBuilder, null, { message: "DB error" });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });

    it("returns 200 with empty participants and zero stats when no registrations", async () => {
      setResult(mockRegistrationsBuilder, []);
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants).toEqual([]);
      expect(body.data.stats.total).toBe(0);
      expect(body.data.stats.confirmed).toBe(0);
      expect(body.data.stats.pending).toBe(0);
    });
  });

  describe("successful response", () => {
    it("returns correct tournament structure with venue and format", async () => {
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      const t = body.data.tournament;
      expect(t.id).toBe(TOUR_ID);
      expect(t.name).toBe("Test Tournament");
      expect(t.venue.name).toBe("KL Convention Centre");
      expect(t.venue.state).toBe("W.P. Kuala Lumpur");
      expect(t.venue.address).toBe("Jalan Pinang");
      expect(t.is_fide_rated).toBe(true);
      expect(t.prizes).toBeNull();
    });

    it("returns participants with resolved user names and ratings", async () => {
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: 1234567,
            fide_name_verified: true,
            fide: {
              standard_rating: null,
              rapid_rating: 1800,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: null },
          },
        },
        {
          id: "reg-2",
          player_id: "u2",
          fee_tier: "early_bird",
          status: "pending_payment",
          registered_at: "2026-01-02T00:00:00Z",
          player: {
            first_name: "Bob",
            last_name: "Lee",
            fide_id: null,
            fide_name_verified: true,
            fide: {
              standard_rating: null,
              rapid_rating: null,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: 1400 },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants).toHaveLength(2);
      expect(body.data.participants[0].name).toBe("Alice Wong");
      expect(body.data.participants[0].rating).toBe(1800);
      expect(body.data.participants[1].name).toBe("Bob Lee");
      expect(body.data.stats.total).toBe(2);
      expect(body.data.stats.confirmed).toBe(1);
      expect(body.data.stats.pending).toBe(1);
    });

    it("uses blitz rating when tournament format is blitz", async () => {
      setResult(mockTournamentBuilder, {
        ...TOURNAMENT_DATA,
        format_type: "blitz",
        rounds: 9,
        pairing_system: "swiss",
      });
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: null,
            fide_name_verified: true,
            fide: {
              standard_rating: 1750,
              rapid_rating: 1700,
              blitz_rating: 1600,
              title: null,
            },
            mcf: { rating: null },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].rating).toBe(1600);
    });

    it("falls back to rapid when blitz format has no blitz rating", async () => {
      setResult(mockTournamentBuilder, {
        ...TOURNAMENT_DATA,
        format_type: "blitz",
        rounds: 9,
        pairing_system: "swiss",
      });
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: null,
            fide_name_verified: true,
            fide: {
              standard_rating: null,
              rapid_rating: 1700,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: null },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].rating).toBe(1700);
    });

    it("uses standard rating when tournament format is classical", async () => {
      setResult(mockTournamentBuilder, {
        ...TOURNAMENT_DATA,
        format_type: "classical",
        rounds: 9,
        pairing_system: "swiss",
      });
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: 9876543,
            fide_name_verified: true,
            fide: {
              standard_rating: 2000,
              rapid_rating: null,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: null },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].rating).toBe(2000);
    });

    it("falls back to rapid when rapid format has no rapid rating", async () => {
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: null,
            fide_name_verified: true,
            fide: {
              standard_rating: 1900,
              rapid_rating: null,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: null },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].rating).toBe(1900);
    });

    it("returns null rating when player has no fide_rating", async () => {
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
            fide_id: null,
            fide_name_verified: true,
            fide: {
              standard_rating: null,
              rapid_rating: null,
              blitz_rating: null,
              title: null,
            },
            mcf: { rating: null },
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].rating).toBeNull();
    });

    it("shows 'Unknown' name when the player row is gone", async () => {
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "missing-user",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: null,
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].name).toBe("Unknown");
    });

    it("reads a draft without a format as an empty one", async () => {
      setResult(mockTournamentBuilder, {
        ...TOURNAMENT_DATA,
        format_type: null,
        rounds: null,
        pairing_system: null,
      });
      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.tournament.format).toEqual({
        type: "",
        system: "",
        rounds: 0,
      });
    });

    it("includes correct participant index ordering", async () => {
      setResult(mockRegistrationsBuilder, [
        {
          id: "reg-1",
          player_id: "u1",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-01T00:00:00Z",
          player: {
            first_name: "Alice",
            last_name: "Wong",
          },
        },
        {
          id: "reg-2",
          player_id: "u2",
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-01-02T00:00:00Z",
          player: {
            first_name: "Bob",
            last_name: "Lee",
          },
        },
      ]);

      const res = await GET(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.participants[0].index).toBe(1);
      expect(body.data.participants[1].index).toBe(2);
    });
  });
});
