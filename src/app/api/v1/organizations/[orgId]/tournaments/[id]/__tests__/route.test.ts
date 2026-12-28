import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getTodayInTimeZone } from "@/lib/tournaments/datetime";
// The real wizard mapping, so a round-trip test exercises what the client
// actually sends rather than a hand-built approximation of it.
import {
  fromEntryFees,
  toEntryFees,
} from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/entryFees";
import { feeRow } from "@/test/entry-fees";
import { appIdFor } from "@/test/identity";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockOrgBuilder,
  mockTournamentFetchBuilder,
  mockTournamentUpdateBuilder,
  mockPaymentsBuilder,
  mockFrom,
  mockGetClaims,
  mockRpc,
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
  const mockTournamentFetchBuilder = makeBuilder({ data: null, error: null });
  const mockTournamentUpdateBuilder = makeBuilder({ data: null, error: null });
  // Paid-registration probe for the edit freeze. count 0 = nobody has paid
  // yet, so paid-locked fields stay editable.
  const mockPaymentsBuilder = makeBuilder({ count: 0, error: null });

  // Track tournament table calls: first is fetch, second is update
  let tournamentCallIndex = 0;

  const mockFrom = vi.fn((table: string) => {
    if (table === "organizations") return mockOrgBuilder;
    if (table === "checkout_attempts") return mockPaymentsBuilder;
    if (table === "tournaments") {
      const builder =
        tournamentCallIndex === 0
          ? mockTournamentFetchBuilder
          : mockTournamentUpdateBuilder;
      tournamentCallIndex += 1;
      return builder;
    }
    return mockOrgBuilder;
  });

  (
    mockFrom as unknown as { _resetTournamentCallIndex: () => void }
  )._resetTournamentCallIndex = () => {
    tournamentCallIndex = 0;
  };

  const mockGetClaims = vi.fn();
  const mockRpc = vi.fn();

  return {
    mockRpc,
    mockOrgBuilder,
      mockTournamentFetchBuilder,
    mockTournamentUpdateBuilder,
    mockPaymentsBuilder,
    mockFrom,
    mockGetClaims,
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
    auth: { getClaims: mockGetClaims },
  }),
}));

const { mockHasOrgPermission } = vi.hoisted(() => ({
  mockHasOrgPermission: vi.fn(),
}));

vi.mock("@/services/supabase/permission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/supabase/permission")>()),
  hasOrgPermission: mockHasOrgPermission,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

import { PATCH } from "../route";
import { prizeCategory } from "@/test/prizes";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ORG_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";
const MEMBER_USER_ID = "aaaaaaaa-0000-0000-0000-000000000002";

const APPROVED_ORG = {
  id: ORG_ID,
  approved_at: "2026-01-01T00:00:00Z",
  created_by: USER_ID,
};

// A far-future draft: exempt from both freeze stages, so it exercises the
// pre-freeze behaviour every other test relied on before the freeze existed.
const EXISTING_TOURNAMENT = {
  id: TOUR_ID,
  status: "draft",
  registration_deadline: "2099-08-01T00:00:00Z",
  registration_closed_at: null,
  start_date: "2099-09-01",
  end_date: "2099-09-02",
  timezone: "Asia/Kuala_Lumpur",
  // The venue pair the timezone is derived from. A patch may carry only one of
  // them, so the route falls back to the stored value for the other.
  venue_country: "MY",
  venue_state: "Selangor",
  // The money values the freeze compares against: the fee rows, as embedded
  // under `fees`, and the columns. An unchanged resend has to compare equal to
  // what the route reads back.
  fees: [feeRow({ amount_cents: 4000 })],
  prize_categories: [prizeCategory()],
  max_participants: 32,
  commission_rate: 10,
};

const UPDATED_TOURNAMENT = {
  id: TOUR_ID,
  name: "Updated Tournament Name",
  status: "draft",
  updated_at: "2026-05-26T12:00:00Z",
};

const VALID_PATCH_BODY = {
  name: "Updated Tournament Name",
  venue_name: "KLCC Convention Centre",
  // A real region name — the route validates it against venue_country and
  // derives the timezone from it, so "Kuala Lumpur" is not a state.
  venue_state: "W.P. Kuala Lumpur",
  venue_city: "Jalan Pinang, 50088 KL",
  format: { type: "rapid", system: "swiss" },
  rounds: 9,
  time_control: { base_minutes: 15, increment_seconds: 10, delay_seconds: 0 },
  start_date: "2099-09-01",
  end_date: "2099-09-02",
  registration_deadline: "2099-08-25T23:59:59Z",
  max_participants: 64,
  is_fide_rated: true,
  is_national_rated: true,
  entry_fees: [{ tier: "standard", amount_cents: 6000 }],
};

function makeRequest(
  orgId: string = ORG_ID,
  id: string = TOUR_ID,
  body: unknown = VALID_PATCH_BODY,
): NextRequest {
  return new NextRequest(
    `http://localhost/api/v1/organizations/${orgId}/tournaments/${id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setUser(id = USER_ID) {
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: id } },
    error: null,
  });
}

function setNoUser() {
  mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
}

function setOrgResult(data: unknown, error: unknown = null) {
  (mockOrgBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ data, error }).then(onfulfilled, onrejected);
}

function setTournamentFetchResult(data: unknown, error: unknown = null) {
  (mockTournamentFetchBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ data, error }).then(onfulfilled, onrejected);
}

function setTournamentUpdateResult(data: unknown, error: unknown = null) {
  (mockTournamentUpdateBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ data, error }).then(onfulfilled, onrejected);
}

/** How many paid registration payments the paid-registration freeze should see. */
function setPaidRegistrationCount(count: number, error: unknown = null) {
  (mockPaymentsBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ count, error }).then(onfulfilled, onrejected);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockReturnValue(mockTournamentUpdateBuilder);
  (
    mockFrom as unknown as { _resetTournamentCallIndex: () => void }
  )._resetTournamentCallIndex();
  setOrgResult(APPROVED_ORG);
  mockHasOrgPermission.mockResolvedValue(true);
  setTournamentFetchResult(EXISTING_TOURNAMENT);
  setTournamentUpdateResult(UPDATED_TOURNAMENT);
  setPaidRegistrationCount(0);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/v1/organizations/[orgId]/tournaments/[id]", () => {
  describe("authentication", () => {
    it("returns 401 when not authenticated", async () => {
      setNoUser();
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe("UNAUTHORIZED");
    });
  });

  describe("input validation", () => {
    it("returns 400 for invalid orgId format", async () => {
      setUser();
      const res = await PATCH(makeRequest("not-a-uuid", TOUR_ID), {
        params: Promise.resolve({ orgId: "not-a-uuid", id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 for invalid tournament ID format", async () => {
      setUser();
      const res = await PATCH(makeRequest(ORG_ID, "not-a-uuid"), {
        params: Promise.resolve({ orgId: ORG_ID, id: "not-a-uuid" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it.each([
      { format: { type: "bullet", system: "swiss" }, rounds: 7 },
      { format: { type: "rapid", system: "swiss" }, rounds: 1.5 },
      { time_control: { base_minutes: -5 } },
    ])("returns 400 for a format or time control outside the lists: %j", async (body) => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, body), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
      expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
    });

    it("writes the format and time control as columns", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      setTournamentUpdateResult(UPDATED_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          format: { type: "Rapid", system: "Round Robin" },
          rounds: 9,
          time_control: { base_minutes: 15, increment_seconds: 10 },
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          time_control_category: "rapid",
          rounds: 9,
          format: "round_robin",
          base_minutes: 15,
          increment_seconds: 10,
          delay_seconds: 0,
        }),
      );
    });

    it("returns 400 for invalid JSON body", async () => {
      setUser();
      const req = new NextRequest(
        `http://localhost/api/v1/organizations/${ORG_ID}/tournaments/${TOUR_ID}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: "not-json",
        },
      );
      const res = await PATCH(req, {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when name is explicitly set to empty string", async () => {
      setUser();
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { name: "" }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.message).toMatch(/name/i);
    });

    it.each([
      ["start_date", /start date/i],
      ["end_date", /end date/i],
      ["registration_deadline", /registration deadline/i],
    ])("returns 400 when %s is cleared, since it can't be empty", async (field, message) => {
      setUser();
      for (const value of ["", null]) {
        const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { [field]: value }), {
          params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
        });
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe("VALIDATION_ERROR");
        expect(body.error.message).toMatch(message);
      }
    });

    it("returns 400 when no fields are provided", async () => {
      setUser();
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, {}), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.message).toMatch(/no fields/i);
    });
  });

  describe("organization checks", () => {
    it("returns 404 when organization does not exist", async () => {
      setUser();
      setOrgResult(null, { code: "PGRST116", message: "Not found" });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 403 when organization is not approved", async () => {
      setUser();
      setOrgResult({ ...APPROVED_ORG, approved_at: null });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("permission checks", () => {
    it("allows the org creator to update a tournament", async () => {
      setUser(USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
    });

    it("allows an org admin member to update a tournament", async () => {
      setUser(MEMBER_USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
    });

    it("allows an org owner member to update a tournament", async () => {
      setUser(MEMBER_USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
    });

    it("returns 403 without tournament.update", async () => {
      setUser(MEMBER_USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      mockHasOrgPermission.mockResolvedValue(false);
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(403);
      expect(mockHasOrgPermission).toHaveBeenCalledWith(ORG_ID, "tournament.update");
      const body = await res.json();
      expect(body.error.code).toBe("FORBIDDEN");
    });

  });

  describe("tournament checks", () => {
    it("returns 404 when tournament does not exist", async () => {
      setUser();
      setTournamentFetchResult(null, {
        code: "PGRST116",
        message: "Not found",
      });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 404 when tournament belongs to a different org", async () => {
      setUser();
      setTournamentFetchResult(null, {
        code: "PGRST116",
        message: "Not found",
      });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(404);
    });
  });

  describe("partial updates", () => {
    it("allows updating only the name", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { name: "New Name Only" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("allows updating entry fees only", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 3000 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("clears the prizes when sent null", async () => {
      setUser();
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { prizes: null }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith("update_tournament", {
        p_tournament_id: TOUR_ID,
        p_user_id: expect.any(String),
        p_columns: {},
        p_prizes: [],
      });
    });

    it("allows updating restrictions to empty array", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { restrictions: [] }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("stores restrictions in their own columns, ages counted on 1 January of the start year", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          restrictions: [
            { type: "age", max: 12 },
            { type: "nationality", value: "my" },
          ],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          max_rating: null,
          min_age: null,
          max_age: 12,
          age_cutoff: "january_1",
          nationality: "MY",
          gender: null,
        }),
      );
    });

    it("refuses a category the stored time control doesn't fit", async () => {
      setUser();
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        time_control_category: "rapid",
        base_minutes: 15,
        increment_seconds: 10,
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          format: { type: "blitz", system: "swiss" },
          rounds: 9,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toMatch(
        /doesn't fit its category/,
      );
    });

    it("refuses a nationality restriction that isn't a country code", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          restrictions: [{ type: "nationality", value: "MYS" }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("successful update", () => {
    it("returns 200 with the updated tournament data", async () => {
      setUser();
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.id).toBe(TOUR_ID);
      expect(body.data.name).toBe("Updated Tournament Name");
      expect(body.data.status).toBe("draft");
      expect(body.data.updated_at).toBeDefined();
    });

    it("works for a published tournament that has not started yet", async () => {
      setUser();
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        status: "published",
      });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.status).toBe("published");
    });

    it("syncs registration_closed_at to the new deadline when not closed early", async () => {
      setUser();
      // Published, closed_at still tracks the deadline (never closed early).
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        status: "published",
        registration_deadline: "2099-08-01T00:00:00Z",
        registration_closed_at: "2099-08-01T00:00:00Z",
      });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          registration_deadline: "2099-08-25T23:59:59Z",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          registration_deadline: "2099-08-25T23:59:59Z",
          registration_closed_at: "2099-08-25T23:59:59Z",
        }),
      );
    });

    it("leaves registration_closed_at untouched when already closed early", async () => {
      setUser();
      // Published and closed early (closed_at < deadline) → deadline edits must
      // not resurrect/move the irreversible early-close timestamp.
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        status: "published",
        registration_deadline: "2099-08-01T00:00:00Z",
        registration_closed_at: "2026-07-01T00:00:00Z",
      });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          registration_deadline: "2099-08-25T23:59:59Z",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          registration_deadline: "2099-08-25T23:59:59Z",
        }),
      );
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.not.objectContaining({
          registration_closed_at: expect.anything(),
        }),
      );
    });
  });

  // The venue's country and state decide its timezone; the client no longer
  // sends one. Three fields describing one place could otherwise disagree.
  describe("venue timezone", () => {
    it("derives the timezone from the venue rather than the request", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      setTournamentUpdateResult(UPDATED_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          venue_state: "Sabah",
          // A client that still sends one is ignored, not trusted.
          timezone: "America/New_York",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          venue_state: "Sabah",
          timezone: "Asia/Kuala_Lumpur",
        }),
      );
    });

    // A patch that moves only the country still has to reconcile against the
    // stored state, because the pair is what names the zone.
    it("falls back to the stored half of the pair", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      setTournamentUpdateResult(UPDATED_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_country: "my" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({
          venue_country: "MY",
          timezone: "Asia/Kuala_Lumpur",
        }),
      );
    });

    it("leaves the timezone alone when the venue is not being moved", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      setTournamentUpdateResult(UPDATED_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { name: "Renamed" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
        expect.not.objectContaining({ timezone: expect.anything() }),
      );
    });

    // Silently coercing this used to pick a zone for a place the organizer
    // never named.
    it("400s on a state the country does not have", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          venue_country: "MY",
          venue_state: "Singapore",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    // A draft is saved from step one, before a state has been picked. Publish
    // is what refuses an incomplete venue.
    it("accepts an empty state on an unfinished draft", async () => {
      setUser();
      setTournamentFetchResult(EXISTING_TOURNAMENT);
      setTournamentUpdateResult(UPDATED_TOURNAMENT);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_state: "" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });
  });

  // Two-stage freeze: money fields lock at the first paid registration,
  // everything locks once the tournament starts.
  describe("edit freeze", () => {
    const PUBLISHED = { ...EXISTING_TOURNAMENT, status: "published" };
    // Deliberately in the past so the date-derived state is "completed"
    // regardless of when the suite runs.
    const STARTED = {
      ...PUBLISHED,
      start_date: "2020-01-01",
      end_date: "2020-01-02",
    };
    // "Today" must be resolved in the SAME timezone the route uses. Building it
    // from toISOString() (UTC) makes this test fail for the eight hours a day
    // when the UTC date is a day behind Kuala Lumpur's — the exact class of bug
    // the timezone column exists to prevent.
    const ONGOING_TODAY = (() => {
      const today = getTodayInTimeZone(PUBLISHED.timezone);
      return { ...PUBLISHED, start_date: today, end_date: today };
    })();

    it("allows money-field edits before anyone has paid", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(0);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 5000 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("409s on a money-field edit once a registration is paid", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          prizes: [],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.code).toBe("CONFLICT");
      // The organizer needs to know WHICH field was refused.
      expect(body.error.details).toContain("prizes");
    });

    it("still allows cosmetic edits after a registration is paid", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_city: "2 New Road" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    // The edit wizard rebuilds the entire draft body on every save, so it always
    // resends entry_fees and max_participants even when the organizer only
    // touched the venue. Refusing that is a false 409: the trigger compares
    // OLD/NEW and would have let it through. This is the payload the client
    // actually sends, not a hand-trimmed one.
    it("allows a venue edit that resends money fields unchanged", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          venue_city: "2 New Road",
          entry_fees: [{ tier: "standard", amount_cents: 4000 }],
          max_participants: PUBLISHED.max_participants,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    // Fees compare as a set of rows with instants compared as instants, so
    // the freeze doesn't depend on how the client wrote them.
    it("ignores fee order and instant spelling when deciding fees are unchanged", async () => {
      setUser();
      setTournamentFetchResult({
        ...PUBLISHED,
        fees: [
          feeRow({
            amount_cents: 4000,
            early_bird_until: "2099-08-01T00:00:00+00:00",
            early_bird_discount_cents: 800,
          }),
          feeRow({ id: 2, tier: "oku", amount_cents: 2000 }),
        ],
      });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [
            { tier: "oku", amount_cents: 2000 },
            {
              tier: "standard",
              amount_cents: 4000,
              early_bird_until: "2099-08-01T08:00:00+08:00",
              early_bird_discount_cents: 800,
            },
          ],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    // The regression the user hit on a seeded tournament: the wizard hydrates
    // entry_fees, the organizer changes only the name, and the wizard writes
    // the fees back. If that round trip is not lossless the freeze sees a fee
    // change and refuses the whole PATCH — the name never lands either, and the
    // client showed nothing. Built with the real helpers, so it fails if either
    // direction of the mapping drifts.
    it("allows a rename that resends fees hydrated from a non-canonical row", async () => {
      const stored = [
        feeRow({
          amount_cents: 4000,
          // The shape the seed used to write: the deadline instant, not the
          // end of the day at the venue.
          early_bird_until: "2099-08-01T00:00:00+00:00",
          early_bird_discount_cents: 800,
        }),
      ];
      setUser();
      setTournamentFetchResult({ ...PUBLISHED, fees: stored });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);

      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          name: "Renamed Tournament",
          entry_fees: toEntryFees(
            fromEntryFees(stored, "Asia/Kuala_Lumpur"),
            { timeZone: "Asia/Kuala_Lumpur" },
          ),
          max_participants: PUBLISHED.max_participants,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );

      expect(res.status).toBe(200);
    });

    it("409s when a resent money field differs by even one cent", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          venue_city: "2 New Road",
          entry_fees: [{ tier: "standard", amount_cents: 4001 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.details).toEqual(["entry_fees"]);
    });

    it("409s on a venue edit once the tournament has started", async () => {
      setUser();
      setTournamentFetchResult(ONGOING_TODAY);
      setPaidRegistrationCount(0);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_city: "2 New Road" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.message).toMatch(/started/i);
    });

    it("409s on a venue edit once the tournament has ended", async () => {
      setUser();
      setTournamentFetchResult(STARTED);
      setPaidRegistrationCount(0);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_city: "2 New Road" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.message).toMatch(/ended/i);
    });

    it("exempts drafts from both stages", async () => {
      setUser();
      // A draft carries placeholder dates that are already "past" by the
      // date-derived rule; freezing on that would make drafts uneditable.
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        start_date: "2020-01-01",
        end_date: "2020-01-02",
      });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 5000 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });
    it("409s on a date change once a registration is paid", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          start_date: "2099-09-08",
          end_date: "2099-09-09",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.details).toEqual(["start_date", "end_date"]);
      expect(body.error.message).toMatch(/already paid/i);
    });

    it("409s on an eligibility change once a registration is paid", async () => {
      setUser();
      setTournamentFetchResult({ ...PUBLISHED, max_rating: null });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          restrictions: [{ type: "rating", max: 1600 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["restrictions"]);
    });

    it("409s on a format or time-control change once a registration is paid", async () => {
      setUser();
      setTournamentFetchResult({
        ...PUBLISHED,
        time_control_category: "rapid",
        rounds: 7,
        format: "swiss",
        base_minutes: 15,
        increment_seconds: 10,
        delay_seconds: 0,
      });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          format: { type: "rapid", system: "knockout" },
          rounds: 9,
          time_control: {
            base_minutes: 15,
            increment_seconds: 10,
            delay_seconds: 0,
          },
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["format"]);
    });

    it("allows changing the rounds after a payment", async () => {
      setUser();
      setTournamentFetchResult({ ...PUBLISHED, rounds: 7 });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { rounds: 9 }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith({
        rounds: 9,
      });
    });

    it("409s on changing the rounds once the tournament has started", async () => {
      setUser();
      setTournamentFetchResult({
        ...PUBLISHED,
        rounds: 7,
        start_date: "2020-01-01",
        end_date: "2099-09-02",
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { rounds: 9 }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["rounds"]);
    });

    it.each([
      [0, 60_000, 200],
      [1, 60_000, 200],
      [0, -60_000, 409],
      [1, -60_000, 409],
    ])(
      "only moves a published deadline later (%i paid, %i ms)",
      async (paid, ms, status) => {
        setUser();
        setTournamentFetchResult(PUBLISHED);
        setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
        setPaidRegistrationCount(paid);
        const res = await PATCH(
          makeRequest(ORG_ID, TOUR_ID, {
            registration_deadline: new Date(
              Date.parse(PUBLISHED.registration_deadline) + ms,
            ).toISOString(),
          }),
          { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
        );

        expect(res.status).toBe(status);
        if (status === 200) return;
        const { error } = await res.json();
        expect(error.details).toEqual(["registration_deadline"]);
        expect(error.message).toMatch(/can only move later/);
      },
    );

    it.each([
      [0, 20000, 200],
      [1, 40000, 200],
      [1, 20000, 409],
    ])(
      "lets prizes grow, not shrink, after a payment (%i paid, %i cents)",
      async (paid, cash_cents, status) => {
        setUser();
        setTournamentFetchResult(PUBLISHED);
        setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
        setPaidRegistrationCount(paid);
        const res = await PATCH(
          makeRequest(ORG_ID, TOUR_ID, {
            prizes: [{ name: "Open", prizes: [{ placement: 1, cash_cents }] }],
          }),
          { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
        );

        expect(res.status).toBe(status);
        if (status === 200) return;
        expect((await res.json()).error.message).toMatch(/only be added to/);
      },
    );

    // Cosmetic fields never lock on payment, so there is nothing to ask the
    // database about.
    it("skips the payment lookup when only cosmetic fields change", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { venue_name: "New Hall" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockFrom).not.toHaveBeenCalledWith("checkout_attempts");
    });

    it("409s on a description edit once the tournament has started", async () => {
      setUser();
      setTournamentFetchResult(ONGOING_TODAY);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          description: "Round 3 pairings are up.",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
    });

    it("names the refused field when a started tournament is renamed", async () => {
      setUser();
      setTournamentFetchResult({ ...ONGOING_TODAY, name: "KL Open" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          name: "KL Open 2099",
          description: "Round 3 pairings are up.",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["name", "description"]);
    });

    it("allows resending unchanged values once the tournament has started", async () => {
      setUser();
      setTournamentFetchResult({ ...ONGOING_TODAY, venue_city: "1 Road" });
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          venue_city: "1 Road",
          max_participants: ONGOING_TODAY.max_participants,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    // Capacity is increase-only once someone has paid: more places harms
    // nobody, fewer could leave a paid player without a seat.
    it("allows raising capacity after a payment", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          max_participants: PUBLISHED.max_participants + 16,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      // A raise is allowed paid or not, so there's nothing to ask.
      expect(mockFrom).not.toHaveBeenCalledWith("checkout_attempts");
    });

    it("409s on lowering capacity after a payment", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          max_participants: PUBLISHED.max_participants - 1,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error.details).toEqual(["max_participants"]);
      expect(body.error.message).toMatch(/capacity and prizes can only be increased/i);
    });

    it("allows removing the limit after a payment", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { max_participants: null }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("409s on adding a limit after a payment", async () => {
      setUser();
      setTournamentFetchResult({ ...PUBLISHED, max_participants: null });
      setPaidRegistrationCount(1);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { max_participants: 500 }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["max_participants"]);
    });

    it("400s on a maximum below 2 instead of removing the limit", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { max_participants: 1 }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
    });

    it("allows lowering capacity before anyone has paid", async () => {
      setUser();
      setTournamentFetchResult(PUBLISHED);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      setPaidRegistrationCount(0);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          max_participants: PUBLISHED.max_participants - 1,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockFrom).toHaveBeenCalledWith("checkout_attempts");
    });

    it("409s on raising capacity once the tournament has started", async () => {
      setUser();
      setTournamentFetchResult(ONGOING_TODAY);
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          max_participants: ONGOING_TODAY.max_participants + 16,
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["max_participants"]);
    });

    it("409s on any change to a cancelled tournament", async () => {
      setUser();
      setTournamentFetchResult({ ...PUBLISHED, status: "cancelled" });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { description: "Postponed." }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/cancelled/i);
    });
  });

  // A published listing must stay one that could have been published.
  describe("published tournaments stay publishable", () => {
    const LISTED = {
      ...EXISTING_TOURNAMENT,
      status: "published",
      name: "KL Open",
      description: null,
      venue_name: "Dewan",
      venue_city: "1 Jalan",
      time_control_category: "rapid",
      rounds: 7,
      format: "swiss",
      base_minutes: 15,
      increment_seconds: 0,
      delay_seconds: 0,
    };

    function patchListed(body: unknown, row: unknown = LISTED) {
      setUser();
      setTournamentFetchResult(row);
      setTournamentUpdateResult({ ...UPDATED_TOURNAMENT, status: "published" });
      return PATCH(makeRequest(ORG_ID, TOUR_ID, body), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
    }

    it("422s when an edit blanks a required field", async () => {
      const res = await patchListed({ venue_city: "" });
      expect(res.status).toBe(422);
      expect((await res.json()).error.details).toEqual([
        "Venue city is required",
      ]);
      expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
    });

    it("422s when an edit shortens the dates past a schedule item", async () => {
      const schedule = [
        {
          title: "Prize giving",
          starts_at: "2099-09-02T18:00:00",
          ends_at: "2099-09-02T19:00:00",
        },
      ];
      const res = await patchListed(
        { end_date: "2099-09-01" },
        { ...LISTED, schedule },
      );
      expect(res.status).toBe(422);
      expect((await res.json()).error.details).toEqual([
        "Some schedule items fall outside the tournament's dates. Change the schedule or the dates.",
      ]);
    });

    it("422s when an edit empties the schedule", async () => {
      const schedule = [
        {
          title: "Round 1",
          starts_at: "2099-09-01T09:00:00",
          ends_at: "2099-09-01T13:00:00",
        },
      ];
      const res = await patchListed({ schedule: [] }, { ...LISTED, schedule });
      expect(res.status).toBe(422);
      expect((await res.json()).error.details).toEqual([
        "Add at least one item to the schedule",
      ]);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("allows new dates without the schedule, which moves with them", async () => {
      const schedule = [
        {
          title: "Round 1",
          starts_at: "2099-09-01T09:00:00",
          ends_at: "2099-09-01T13:00:00",
        },
      ];
      const res = await patchListed(
        { start_date: "2099-09-05", end_date: "2099-09-06" },
        { ...LISTED, schedule },
      );
      expect(res.status).toBe(200);
    });

    it("422s when an edit moves the start date into the past", async () => {
      const today = getTodayInTimeZone(LISTED.timezone);
      const res = await patchListed({ start_date: today, end_date: today });
      expect(res.status).toBe(422);
      expect((await res.json()).error.details).toContain(
        "Start date must be a future date",
      );
    });

    it("409s when an edit moves the deadline into the past", async () => {
      const res = await patchListed({
        registration_deadline: "2020-01-01T00:00:00Z",
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual([
        "registration_deadline",
      ]);
    });

    // A deadline that has passed is a closed registration. Resending it with
    // a new description (in another offset, as the wizard does) is no change.
    it("allows an edit that resends a deadline already in the past", async () => {
      const res = await patchListed(
        {
          description: "Registration is closed.",
          registration_deadline: "2020-01-01T00:00:00Z",
        },
        { ...LISTED, registration_deadline: "2020-01-01T08:00:00+08:00" },
      );
      expect(res.status).toBe(200);
    });

    it("lets a listing that predates a rule be edited without fixing it", async () => {
      const res = await patchListed(
        { description: "Now with parking" },
        { ...LISTED, base_minutes: 0 },
      );
      expect(res.status).toBe(200);
    });
  });

  describe("schedule", () => {
    const ROUND_1 = {
      title: "Round 1",
      starts_at: "2099-09-01T09:00:00",
      ends_at: "2099-09-01T13:00:00",
    };
    const DAY_2 = {
      title: "Prize giving",
      starts_at: "2099-09-02T18:00:00",
      ends_at: "2099-09-02T19:00:00",
    };
    const SCHEDULED = { ...EXISTING_TOURNAMENT, schedule: [ROUND_1, DAY_2] };

    function patchSchedule(body: unknown, row: unknown = SCHEDULED) {
      setUser();
      setTournamentFetchResult(row);
      return PATCH(makeRequest(ORG_ID, TOUR_ID, body), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
    }

    it("saves the details and the schedule in one call", async () => {
      const res = await patchSchedule({
        name: "Renamed",
        schedule: [{ ...ROUND_1, title: " Round 1 " }],
      });
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledExactlyOnceWith("update_tournament", {
        p_tournament_id: TOUR_ID,
        p_user_id: appIdFor(USER_ID),
        p_columns: { name: "Renamed" },
        p_schedule: [ROUND_1],
      });
      expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
    });

    it("leaves an unchanged schedule alone, in any order", async () => {
      const res = await patchSchedule({
        name: "Renamed",
        schedule: [DAY_2, ROUND_1],
      });
      expect(res.status).toBe(200);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("sends the schedule again when the dates change, as they move it", async () => {
      const res = await patchSchedule({
        start_date: "2099-08-31",
        schedule: [ROUND_1, DAY_2],
      });
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith(
        "update_tournament",
        expect.objectContaining({ p_schedule: [ROUND_1, DAY_2] }),
      );
    });

    it("names the item outside the dates being saved", async () => {
      const res = await patchSchedule({
        end_date: "2099-09-01",
        schedule: [ROUND_1, DAY_2],
      });
      expect(res.status).toBe(422);
      expect((await res.json()).error.message).toBe(
        '"Prize giving" falls outside the tournament\'s dates.',
      );
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("names the items that overlap", async () => {
      const res = await patchSchedule({
        schedule: [
          ROUND_1,
          {
            title: "Round 2",
            starts_at: "2099-09-01T12:00:00",
            ends_at: "2099-09-01T15:00:00",
          },
        ],
      });
      expect(res.status).toBe(422);
      expect((await res.json()).error.message).toBe(
        '"Round 2" starts before "Round 1" ends.',
      );
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("400s on a list that can't be read or is too long", async () => {
      expect((await patchSchedule({ schedule: "x" })).status).toBe(400);
      (
        mockFrom as unknown as { _resetTournamentCallIndex: () => void }
      )._resetTournamentCallIndex();
      const tooMany = await patchSchedule({
        schedule: Array.from({ length: 51 }, () => ROUND_1),
      });
      expect(tooMany.status).toBe(400);
      expect((await tooMany.json()).error.message).toMatch(/at most 50/);
    });

    it("refuses once the tournament was cancelled", async () => {
      const res = await patchSchedule(
        { schedule: [ROUND_1] },
        { ...SCHEDULED, status: "cancelled" },
      );
      expect(res.status).toBe(409);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it.each([
      ["SCHEDULE_LOCKED: started", 409],
      ["SCHEDULE_INVALID: outside_dates", 422],
      ["SCHEDULE_INVALID: overlap", 422],
      ["SCHEDULE_OUTSIDE_DATES: tournament x", 422],
    ])("maps the database's %s to %i", async (message, status) => {
      setTournamentUpdateResult(null, { code: "P0001", message });
      expect((await patchSchedule({ schedule: [ROUND_1] })).status).toBe(
        status,
      );
    });
  });

  describe("capacity below the seats taken", () => {
    it("returns 422 naming the count when the trigger refuses the decrease", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "P0001",
        message: `CAPACITY_BELOW_TAKEN: 5 places are already taken; tournament ${TOUR_ID} cannot drop to 3`,
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { max_participants: 3 }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.message).toBe(
        "5 places are already taken, so capacity can't go below 5.",
      );
    });

    it("leaves any other trigger refusal as a 500", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "P0001",
        message: "something else entirely",
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { max_participants: 3 }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
    });

    it("needs the trigger's SQLSTATE, not just its wording", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "XX000",
        message: "CAPACITY_BELOW_TAKEN: 5 places are already taken",
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { max_participants: 3 }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
    });
  });

  describe("database errors", () => {
    it.each([
      ["23514", "REGISTRATION_DEADLINE_LATE: 1 hour", 422],
      ["23505", 'violates "uq_tournaments_name_published"', 409],
    ])("maps %s %s to a %i", async (code, message, status) => {
      setUser();
      setTournamentUpdateResult(null, { code, message });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(status);
    });

    it("returns 500 when the update fails", async () => {
      setUser();
      setTournamentUpdateResult(null, { message: "DB constraint violation" });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });

    it("returns 500 when the org query fails with a generic DB error", async () => {
      setUser();
      setOrgResult(null, { code: "DB_ERROR", message: "Connection timeout" });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });

    it("returns 500 when the tournament fetch fails with a generic DB error", async () => {
      setUser();
      setTournamentFetchResult(null, {
        code: "DB_ERROR",
        message: "Query timeout",
      });
      const res = await PATCH(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });
  });

  describe("field-level patch branches", () => {
    it("patches description with a non-empty string", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { description: "Updated description." }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("sets description to null when provided as empty string", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, { description: "" }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("saves changed prizes through update_tournament", async () => {
      setUser();
      const prizes = [
        { name: "Open", prizes: [{ placement: 1, cash_cents: 100000 }] },
        {
          name: "Best Game",
          is_oku: true,
          prizes: [{ items: ["trophy"] }],
        },
      ];
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { prizes }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith("update_tournament", {
        p_tournament_id: TOUR_ID,
        p_user_id: expect.any(String),
        p_columns: {},
        p_prizes: [
          {
            name: "Open",
            is_oku: false,
            prizes: [
              { placement: 1, cash_cents: 100000, items: [], description: null },
            ],
          },
          {
            name: "Best Game",
            is_oku: true,
            prizes: [
              { placement: null, cash_cents: null, items: ["trophy"], description: null },
            ],
          },
        ],
      });
    });

    it("leaves unchanged prizes alone", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          name: "Renamed",
          prizes: [{ name: "Open", prizes: [{ placement: 1, cash_cents: 30000 }] }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("400s prizes the table would refuse", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          prizes: [{ name: "Open", prizes: [{ placement: 1 }] }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("409s prizes a payment made final in the meantime", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "P0001",
        message: "PRIZES_REDUCED: tournament x",
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { prizes: [] }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.message).toMatch(/only be added to/);
    });

    it("409s prizes once a winner is recorded", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "P0001",
        message: "PRIZES_FROZEN: tournament x",
      });
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { prizes: [] }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["prizes"]);
    });

    it("patches restrictions with a non-empty array", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          restrictions: [{ type: "rating", max: 2000 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
    });

    it("saves changed fees through update_tournament", async () => {
      setUser();
      const fees = [
        {
          tier: "standard",
          amount_cents: 5000,
          early_bird_until: "2099-08-01T23:59:59+08:00",
          early_bird_discount_cents: 1000,
        },
        { tier: "rating_based", amount_cents: 3000, max_rating: 1400 },
      ];
      const res = await PATCH(makeRequest(ORG_ID, TOUR_ID, { entry_fees: fees }), {
        params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
      });
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith("update_tournament", {
        p_tournament_id: TOUR_ID,
        p_user_id: appIdFor(USER_ID),
        p_columns: {},
        p_fees: [expect.objectContaining(fees[0]), expect.objectContaining(fees[1])],
      });
      expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
    });

    it("400s on fees in the old shape", async () => {
      setUser();
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: { standard: { amount_cents: 5000 }, additional: [] },
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("409s with entry_fees when a registration already froze them", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "P0001",
        message: "ENTRY_FEES_FROZEN: tournament x has registrations",
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 4500 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error.details).toEqual(["entry_fees"]);
    });

    it("422s when the fee periods don't fit the tournament", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "23514", message: "ENTRY_FEE_PERIODS: fee 1 of tournament x",
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 4500 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(422);
      expect((await res.json()).error.message).toMatch(/registration deadline/);
    });

    it("422s when a new deadline comes before an early bird ends", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "23514",
        message: "ENTRY_FEE_PERIODS: fee 1 of tournament x",
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          registration_deadline: "2099-08-01T00:00:00Z",
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(422);
    });

    describe("the age cutoff", () => {
      const patchWith = async (
        stored: Record<string, unknown>,
        body: Record<string, unknown>,
      ) => {
        setUser();
        setTournamentFetchResult({
          ...EXISTING_TOURNAMENT,
          max_age: 12,
          ...stored,
        });
        return PATCH(makeRequest(ORG_ID, TOUR_ID, body), {
          params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }),
        });
      };

      it("changes on its own", async () => {
        const res = await patchWith(
          { age_cutoff: "january_1" },
          { age_cutoff: "december_31" },
        );
        expect(res.status).toBe(200);
        expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
          expect.objectContaining({ age_cutoff: "december_31" }),
        );
      });

      it("isn't touched when the start date moves", async () => {
        const res = await patchWith(
          { age_cutoff: "birthday" },
          { start_date: "2099-09-02" },
        );
        expect(res.status).toBe(200);
        expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
          expect.not.objectContaining({ age_cutoff: expect.anything() }),
        );
      });

      it("survives an edit to the restrictions that doesn't mention it", async () => {
        const res = await patchWith(
          { age_cutoff: "december_31" },
          { restrictions: [{ type: "age", max: 14 }] },
        );
        expect(res.status).toBe(200);
        expect(mockTournamentUpdateBuilder.update).toHaveBeenCalledWith(
          expect.objectContaining({ max_age: 14, age_cutoff: "december_31" }),
        );
      });

      it("goes with the last age rule, and stays for an age-based fee", async () => {
        const stored = {
          max_rating: 1600,
          age_cutoff: "december_31",
          fees: [feeRow({ tier: "age_based", max_age: 12 })],
        };
        await patchWith(stored, { restrictions: [] });
        expect(mockTournamentUpdateBuilder.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            max_age: null,
            max_rating: null,
            age_cutoff: "december_31",
          }),
        );
        await patchWith({ ...stored, fees: [] }, { restrictions: [] });
        expect(mockTournamentUpdateBuilder.update).toHaveBeenLastCalledWith(
          expect.objectContaining({ max_age: null, age_cutoff: null }),
        );
      });

      it("refuses a value outside the list", async () => {
        const res = await patchWith(
          { age_cutoff: "january_1" },
          { age_cutoff: "easter" },
        );
        expect(res.status).toBe(400);
        expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
      });
    });

    it("gives the tournament an age cutoff when an age-based fee is added", async () => {
      setUser();
      await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [
            { tier: "standard", amount_cents: 4000 },
            { tier: "age_based", amount_cents: 2000, max_age: 12 },
          ],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(mockRpc).toHaveBeenCalledWith(
        "update_tournament",
        expect.objectContaining({
          p_columns: { age_cutoff: "january_1" },
        }),
      );
    });

    it("saves the columns and the fees in one call when both change", async () => {
      setUser();
      setTournamentFetchResult({
        ...EXISTING_TOURNAMENT,
        age_cutoff: "january_1",
        fees: [
          feeRow({ amount_cents: 4000 }),
          feeRow({ id: 2, tier: "age_based", amount_cents: 2000, max_age: 12 }),
        ],
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          name: "No Age Fee",
          restrictions: [],
          entry_fees: [{ tier: "standard", amount_cents: 4000 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(200);
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith("update_tournament", {
        p_tournament_id: TOUR_ID,
        p_user_id: appIdFor(USER_ID),
        p_columns: expect.objectContaining({
          name: "No Age Fee",
          age_cutoff: null,
        }),
        p_fees: [
          expect.objectContaining({ tier: "standard", amount_cents: 4000 }),
        ],
      });
      expect(mockTournamentUpdateBuilder.update).not.toHaveBeenCalled();
    });

    it("400s on fees the database refuses", async () => {
      setUser();
      setTournamentUpdateResult(null, {
        code: "23514",
        message:
          'new row for relation "tournament_entry_fees" violates check constraint "chk_tournament_entry_fees_amount"',
      });
      const res = await PATCH(
        makeRequest(ORG_ID, TOUR_ID, {
          entry_fees: [{ tier: "standard", amount_cents: 4500 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID, id: TOUR_ID }) },
      );
      expect(res.status).toBe(400);
    });
  });
});
