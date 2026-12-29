import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockOrgBuilder, mockInsertBuilder, mockFrom, mockGetClaims, mockRpc } =
  vi.hoisted(() => {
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
        "delete",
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
    const mockInsertBuilder = makeBuilder({ data: null, error: null });

    const mockFrom = vi.fn((table: string) => {
      if (table === "organizations") return mockOrgBuilder;
      if (table === "tournaments") return mockInsertBuilder;
      return mockOrgBuilder;
    });

    const mockGetClaims = vi.fn();
    const mockRpc = vi.fn();

    return {
      mockOrgBuilder,
      mockInsertBuilder,
      mockFrom,
      mockGetClaims,
      mockRpc,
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

import { POST } from "../route";
import { appIdFor } from "@/test/identity";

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

const CREATED_TOURNAMENT = {
  id: TOUR_ID,
  name: "KL Open Rapid 2026",
  status: "draft",
  created_at: "2026-05-26T00:00:00Z",
};

const VALID_BODY = {
  name: "KL Open Rapid 2026",
  venue_name: "KLCC",
  // A real region name — the route validates it against venue_country and
  // derives the timezone from it, so "Kuala Lumpur" is not a state.
  venue_state: "W.P. Kuala Lumpur",
  venue_city: "Jalan Pinang, 50088 KL",
  format: { type: "rapid", system: "swiss" },
  rounds: 7,
  time_control: { base_minutes: 10, increment_seconds: 5, delay_seconds: 0 },
  start_date: "2026-08-15",
  end_date: "2026-08-16",
  registration_deadline: "2026-08-10T23:59:59Z",
  max_participants: 120,
  is_fide_rated: true,
  is_national_rated: false,
  entry_fees: [{ tier: "standard", amount_cents: 5000 }],
};

function makeRequest(
  orgId: string = ORG_ID,
  body: unknown = VALID_BODY,
): NextRequest {
  return new NextRequest(
    `http://localhost/api/v1/organizations/${orgId}/tournaments`,
    {
      method: "POST",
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

function setInsertResult(data: unknown, error: unknown = null) {
  (mockInsertBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve({ data, error }).then(onfulfilled, onrejected);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockResolvedValue({ data: [], error: null });
  setOrgResult(APPROVED_ORG);
  mockHasOrgPermission.mockResolvedValue(true);
  setInsertResult(CREATED_TOURNAMENT);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/v1/organizations/[orgId]/tournaments", () => {
  describe("authentication", () => {
    it("returns 401 when not authenticated", async () => {
      setNoUser();
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe("UNAUTHORIZED");
    });
  });

  describe("input validation", () => {
    it("returns 400 for invalid orgId format", async () => {
      setUser();
      const res = await POST(makeRequest("not-a-uuid"), {
        params: Promise.resolve({ orgId: "not-a-uuid" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when name is missing", async () => {
      setUser();
      const res = await POST(makeRequest(ORG_ID, { ...VALID_BODY, name: "" }), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.message).toMatch(/name/i);
    });

    it("returns 400 for a nationality restriction that isn't a country code", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          restrictions: [{ type: "nationality", value: "Malaysia" }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when the time control doesn't fit the category", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          format: { type: "classical", system: "swiss" },
          rounds: 7,
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("inserts restrictions as columns", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          restrictions: [
            { type: "rating", max: 1600 },
            { type: "gender", value: "female" },
          ],
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          max_rating: 1600,
          gender: "female",
          max_age: null,
          age_cutoff: null,
        }),
      );
    });

    it("returns 400 for a format type outside the list", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          format: { type: "bullet", system: "swiss" },
          rounds: 7,
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("returns 400 for invalid JSON body", async () => {
      setUser();
      const req = new NextRequest(
        `http://localhost/api/v1/organizations/${ORG_ID}/tournaments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "not-json",
        },
      );
      const res = await POST(req, {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe("organization checks", () => {
    it("returns 404 when organization does not exist", async () => {
      setUser();
      setOrgResult(null, { code: "PGRST116", message: "Not found" });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 403 when organization is not approved", async () => {
      setUser();
      setOrgResult({ ...APPROVED_ORG, approved_at: null });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("permission checks", () => {
    it("allows the org creator to create a tournament", async () => {
      setUser(USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
    });

    it("allows an org admin member to create a tournament", async () => {
      setUser(MEMBER_USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
    });

    it("returns 403 without tournament.create", async () => {
      setUser(MEMBER_USER_ID);
      setOrgResult({ ...APPROVED_ORG, created_by: USER_ID });
      mockHasOrgPermission.mockResolvedValue(false);
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(403);
      expect(mockHasOrgPermission).toHaveBeenCalledWith(
        ORG_ID,
        "tournament.create",
      );
      const body = await res.json();
      expect(body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("successful creation", () => {
    it("returns 201 with the created tournament", async () => {
      setUser();
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.data.id).toBe(TOUR_ID);
      expect(body.data.name).toBe("KL Open Rapid 2026");
      expect(body.data.status).toBe("draft");
    });

    it("creates a draft tournament with only a name (partial wizard data)", async () => {
      setUser();
      const res = await POST(makeRequest(ORG_ID, { name: "My Draft" }), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          time_control_category: null,
          rounds: null,
          format: null,
          base_minutes: 0,
          increment_seconds: 0,
          delay_seconds: 0,
          start_date: null,
          end_date: null,
          registration_deadline: null,
          venue_name: null,
          venue_state: null,
          venue_city: null,
          max_participants: null,
        }),
      );
    });

    it.each([1, 0, 2.5, "50", 40000])(
      "refuses a maximum of %s instead of storing no limit",
      async (max_participants) => {
        setUser();
        const res = await POST(
          makeRequest(ORG_ID, { name: "My Draft", max_participants }),
          { params: Promise.resolve({ orgId: ORG_ID }) },
        );
        expect(res.status).toBe(400);
        expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
      },
    );

    it("stores blank venue text as unset, not as an empty string", async () => {
      setUser();
      await POST(
        makeRequest(ORG_ID, {
          name: "My Draft",
          venue_name: "  ",
          venue_city: "",
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ venue_name: null, venue_city: null }),
      );
    });

    it("writes the format and time control as columns", async () => {
      setUser();
      const res = await POST(makeRequest(ORG_ID, VALID_BODY), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          time_control_category: "rapid",
          rounds: 7,
          format: "swiss",
          base_minutes: 10,
          increment_seconds: 5,
          delay_seconds: 0,
        }),
      );
    });
  });

  // The venue's country and state decide its timezone; the client no longer
  // sends one.
  describe("venue timezone", () => {
    it("derives the timezone from the venue rather than the request", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          venue_state: "Sarawak",
          // A client that still sends one is ignored, not trusted.
          timezone: "America/New_York",
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          venue_state: "Sarawak",
          timezone: "Asia/Kuala_Lumpur",
        }),
      );
    });

    it("400s on a state the country does not have", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, venue_state: "Singapore" }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("entry fees", () => {
    it("saves the fees through replace_tournament_entry_fees as the caller", async () => {
      setUser();
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.not.objectContaining({ entry_fees: expect.anything() }),
      );
      expect(mockRpc).toHaveBeenCalledWith("replace_tournament_entry_fees", {
        p_tournament_id: TOUR_ID,
        p_user_id: appIdFor(USER_ID),
        p_fees: [
          expect.objectContaining({ tier: "standard", amount_cents: 5000 }),
        ],
      });
    });

    it("skips the call for a draft with no fees yet", async () => {
      setUser();
      await POST(makeRequest(ORG_ID, { name: "My Draft" }), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("400s on fees in the old shape, before inserting anything", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          entry_fees: { standard: { amount_cents: 5000 }, additional: [] },
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("400s on a paid fee under RM5", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          entry_fees: [{ tier: "standard", amount_cents: 300 }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("gives a tournament with an age-based fee an age cutoff", async () => {
      setUser();
      await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          entry_fees: [
            { tier: "standard", amount_cents: 5000 },
            { tier: "age_based", amount_cents: 2000, max_age: 12 },
          ],
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ age_cutoff: "january_1" }),
      );
    });

    it.each(["january_1", "birthday", "december_31"])(
      "counts ages on the organizer's choice: %s",
      async (age_cutoff) => {
        setUser();
        const res = await POST(
          makeRequest(ORG_ID, {
            ...VALID_BODY,
            age_cutoff,
            restrictions: [{ type: "age", max: 12 }],
          }),
          { params: Promise.resolve({ orgId: ORG_ID }) },
        );
        expect(res.status).toBe(201);
        expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
          expect.objectContaining({ max_age: 12, age_cutoff }),
        );
      },
    );

    it("returns 400 for an age cutoff outside the list", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, age_cutoff: "easter" }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("removes the new draft when the fees are refused", async () => {
      setUser();
      mockRpc.mockResolvedValue({
        data: null,
        error: { code: "23514", message: "chk_tournament_entry_fees_amount" },
      });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.delete).toHaveBeenCalled();
      expect(mockInsertBuilder.eq).toHaveBeenCalledWith("id", TOUR_ID);
    });
  });

  describe("schedule", () => {
    const ROUND_1 = {
      title: "Round 1",
      starts_at: "2026-08-15T09:00:00",
      ends_at: "2026-08-15T13:00:00",
    };

    it("saves the items with the new draft", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, schedule: [ROUND_1] }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(201);
      expect(mockRpc).toHaveBeenCalledWith("replace_tournament_schedule", {
        p_tournament_id: TOUR_ID,
        p_user_id: appIdFor(USER_ID),
        p_items: [ROUND_1],
      });
    });

    it("422s on an item outside the dates, before creating anything", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          schedule: [{ ...ROUND_1, ends_at: "2026-08-17T09:00:00" }],
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(422);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("removes the new draft when the schedule is refused", async () => {
      setUser();
      mockRpc.mockImplementation(async (name: string) =>
        name === "replace_tournament_schedule"
          ? { data: null, error: { message: "SCHEDULE_INVALID: times" } }
          : { data: 1, error: null },
      );
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, schedule: [ROUND_1] }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(422);
      expect(mockInsertBuilder.delete).toHaveBeenCalled();
    });
  });

  describe("prizes", () => {
    const PRIZES = [
      { name: "Open", prizes: [{ placement: 1, cash_cents: 50000 }] },
    ];

    it("saves the prizes through replace_tournament_prizes as the caller", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, prizes: PRIZES }),
        {
          params: Promise.resolve({ orgId: ORG_ID }),
        },
      );
      expect(res.status).toBe(201);
      expect(mockInsertBuilder.insert).toHaveBeenCalledWith(
        expect.not.objectContaining({ prizes: expect.anything() }),
      );
      expect(mockRpc).toHaveBeenCalledWith("replace_tournament_prizes", {
        p_tournament_id: TOUR_ID,
        p_user_id: expect.any(String),
        p_categories: [
          {
            name: "Open",
            is_oku: false,
            prizes: [
              { placement: 1, cash_cents: 50000, items: [], description: null },
            ],
          },
        ],
      });
    });

    it("skips the call for a draft with no prizes yet", async () => {
      setUser();
      await POST(makeRequest(), { params: Promise.resolve({ orgId: ORG_ID }) });
      expect(mockRpc).not.toHaveBeenCalledWith(
        "replace_tournament_prizes",
        expect.anything(),
      );
    });

    it("400s on prizes in the old shape, before inserting anything", async () => {
      setUser();
      const res = await POST(
        makeRequest(ORG_ID, {
          ...VALID_BODY,
          prizes: { categories: [], special: [] },
        }),
        { params: Promise.resolve({ orgId: ORG_ID }) },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.insert).not.toHaveBeenCalled();
    });

    it("removes the new draft when the prizes are refused", async () => {
      setUser();
      mockRpc.mockImplementation(async (name: string) =>
        name === "replace_tournament_prizes"
          ? {
              data: null,
              error: {
                code: "23505",
                message: "uq_tournament_prizes_placement",
              },
            }
          : { data: 1, error: null },
      );
      const res = await POST(
        makeRequest(ORG_ID, { ...VALID_BODY, prizes: PRIZES }),
        {
          params: Promise.resolve({ orgId: ORG_ID }),
        },
      );
      expect(res.status).toBe(400);
      expect(mockInsertBuilder.delete).toHaveBeenCalled();
    });
  });

  describe("database errors", () => {
    it("returns 500 when the insert fails", async () => {
      setUser();
      setInsertResult(null, { message: "DB constraint violation" });
      const res = await POST(makeRequest(), {
        params: Promise.resolve({ orgId: ORG_ID }),
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error.code).toBe("INTERNAL_ERROR");
    });
  });
});
