import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appIdFor, playerIdFor } from "@/test/identity";
import { NextRequest } from "next/server";
import { GET } from "../route";
import { INTERNAL_ERROR_MESSAGE } from "@/lib/http/internal-error";

// ---------------------------------------------------------------------------
// Mock Supabase server client (user auth)
// ---------------------------------------------------------------------------

const { mockGetClaims } = vi.hoisted(() => {
  const mockGetClaims = vi.fn();
  return { mockGetClaims };
});

const { mockReschedulesFor } = vi.hoisted(() => ({
  mockReschedulesFor: vi.fn(),
}));

vi.mock("@/services/reschedules/registrations", () => ({
  reschedulesFor: mockReschedulesFor,
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
    auth: { getClaims: mockGetClaims },
  }),
}));

// ---------------------------------------------------------------------------
// Mock Supabase admin client (data queries)
// ---------------------------------------------------------------------------

const { mockRegistrationsBuilder, mockFrom, mockRpc } = vi.hoisted(() => {
  function makeBuilder(finalResult: { data: unknown; error: unknown }) {
    const chain: Record<string, unknown> = {};
    const methods = ["select", "eq", "in", "order"];
    for (const m of methods) {
      chain[m] = vi.fn(() => chain);
    }
    chain.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) => Promise.resolve(finalResult).then(onfulfilled, onrejected);
    return chain;
  }

  const mockRegistrationsBuilder = makeBuilder({ data: [], error: null });
  const mockFrom = vi.fn(() => mockRegistrationsBuilder);
  // The lazy expiry sweep runs before the listing query.
  const mockRpc = vi.fn().mockResolvedValue({ data: [], error: null });
  return { mockRegistrationsBuilder, mockFrom, mockRpc };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

const { mockListDependents } = vi.hoisted(() => ({
  mockListDependents: vi.fn(),
}));

vi.mock("@/services/guardianship/dependents", () => ({
  listDependents: mockListDependents,
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const AUTHENTICATED_USER = { id: "user-123" };

function makeRegistration(overrides: Record<string, unknown> = {}) {
  return {
    id: "reg-1",
    fee: { tier: "standard", amount_cents: 5000 },
    status: "confirmed",
    cancellation_reason: null,
    created_at: "2026-02-22T12:00:00Z",
    confirmed_at: "2026-02-22T12:01:30Z",
    current_payment_id: 71,
    tournaments: {
      id: "tournament-1",
      name: "KL Open Rapid 2026",
      start_date: "2026-03-15",
      end_date: "2026-03-16",
      timezone: "Asia/Singapore",
      venue_name: "Kuala Lumpur Convention Centre",
      venue_state: "Kuala Lumpur",
      time_control_category: "rapid",
      rounds: 7,
      format: "swiss",
      base_minutes: 10,
      increment_seconds: 5,
      delay_seconds: 0,
      status: "published",
    },
    ...overrides,
  };
}

function makeRequest(url = "http://localhost/api/v1/me/registrations") {
  return new NextRequest(url);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setQueryResult(data: unknown, error: unknown = null) {
  const result = { data, error };
  (mockRegistrationsBuilder as Record<string, unknown>).then = (
    onfulfilled: (v: unknown) => unknown,
    onrejected?: (r: unknown) => unknown,
  ) => Promise.resolve(result).then(onfulfilled, onrejected);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GET /api/v1/me/registrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: AUTHENTICATED_USER.id } },
    });
    mockRpc.mockResolvedValue({ data: [], error: null });
    mockListDependents.mockResolvedValue({ ok: true, data: [] });
    mockReschedulesFor.mockResolvedValue(new Map());
    setQueryResult([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      mockGetClaims.mockResolvedValue({ data: { claims: null } });

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(res.status).toBe(401);
      expect(json.error.code).toBe("UNAUTHORIZED");
    });

    it("queries registrations for the authenticated user only", async () => {
      setQueryResult([]);

      await GET(makeRequest());

      const inMock = mockRegistrationsBuilder.in as ReturnType<typeof vi.fn>;
      expect(inMock).toHaveBeenCalledWith("player_id", [
        playerIdFor(appIdFor(AUTHENTICATED_USER.id)),
      ]);
    });
  });

  describe("dependents", () => {
    const DEPENDENT_ID = "dependent-1";

    beforeEach(() => {
      mockListDependents.mockResolvedValue({
        ok: true,
        data: [{ id: DEPENDENT_ID, first_name: "Aina", last_name: "Rahman" }],
      });
    });

    it("lists the caller's and their active dependents' registrations", async () => {
      await GET(makeRequest());

      expect(mockListDependents).toHaveBeenCalledWith(
        appIdFor(AUTHENTICATED_USER.id),
      );
      const inMock = mockRegistrationsBuilder.in as ReturnType<typeof vi.fn>;
      expect(inMock).toHaveBeenCalledWith("player_id", [
        playerIdFor(appIdFor(AUTHENTICATED_USER.id)),
        DEPENDENT_ID,
      ]);
    });

    it("expires each player's lapsed checkouts", async () => {
      await GET(makeRequest());

      const swept = mockRpc.mock.calls
        .filter(([fn]) => fn === "expire_stale_pending_payments")
        .map(([, args]) => (args as { p_player_id: string }).p_player_id);
      expect(swept).toEqual([
        playerIdFor(appIdFor(AUTHENTICATED_USER.id)),
        DEPENDENT_ID,
      ]);
    });

    it("labels a dependent's registration with the player's name", async () => {
      setQueryResult([
        makeRegistration({ id: "own", player_id: playerIdFor(appIdFor(AUTHENTICATED_USER.id)) }),
        makeRegistration({ id: "theirs", player_id: DEPENDENT_ID }),
      ]);

      const res = await GET(makeRequest());
      const json = await res.json();
      const byId = Object.fromEntries(
        json.data.map((r: { id: string }) => [r.id, r]),
      );

      expect(byId.own.participant).toBeNull();
      expect(byId.theirs.participant).toEqual({
        id: DEPENDENT_ID,
        name: "Aina Rahman",
      });
    });

    it("names who each registration was paid for with in one checkout", async () => {
      setQueryResult([
        makeRegistration({
          id: "own",
          player_id: playerIdFor(appIdFor(AUTHENTICATED_USER.id)),
          current_payment_id: "pay-own",
        }),
        makeRegistration({
          id: "theirs",
          player_id: DEPENDENT_ID,
          current_payment_id: "pay-theirs",
        }),
        makeRegistration({
          id: "alone",
          player_id: DEPENDENT_ID,
          current_payment_id: "pay-alone",
        }),
      ]);
      const payments = {
        select: vi.fn(() => payments),
        in: vi.fn(() =>
          Promise.resolve({
            data: [
              { id: "pay-own", checkout_attempt_id: "cart-1" },
              { id: "pay-theirs", checkout_attempt_id: "cart-1" },
              { id: "pay-alone", checkout_attempt_id: "cart-2" },
            ],
            error: null,
          }),
        ),
      };
      mockFrom.mockImplementation(((table: string) =>
        table === "payments" ? payments : mockRegistrationsBuilder) as never);

      const res = await GET(makeRequest());
      const json = await res.json();
      const byId = Object.fromEntries(
        json.data.map((r: { id: string; paid_with: string[] }) => [r.id, r.paid_with]),
      );
      mockFrom.mockImplementation(() => mockRegistrationsBuilder);

      expect(payments.in).toHaveBeenCalledWith("id", ["pay-own", "pay-theirs", "pay-alone"]);
      expect(byId).toEqual({ own: ["Aina Rahman"], theirs: ["you"], alone: [] });
    });

    it("returns 500 when the dependents can't be loaded", async () => {
      mockListDependents.mockResolvedValue({ ok: false, error: { message: "boom" } });
      vi.spyOn(console, "error").mockImplementation(() => {});

      const res = await GET(makeRequest());

      expect(res.status).toBe(500);
    });
  });

  describe("response shape", () => {
    it("returns 200 with data, next_cursor, and has_more", async () => {
      setQueryResult([makeRegistration()]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json).toHaveProperty("data");
      expect(json).toHaveProperty("next_cursor", null);
      expect(json).toHaveProperty("has_more", false);
      expect(Array.isArray(json.data)).toBe(true);
    });

    it("shapes each registration item correctly", async () => {
      setQueryResult([makeRegistration()]);

      const res = await GET(makeRequest());
      const json = await res.json();
      const item = json.data[0];

      expect(item.id).toBe("reg-1");
      expect(item.tier).toBe("standard");
      expect(item.status).toBe("confirmed");
      expect(item.created_at).toBe("2026-02-22T12:00:00Z");
      expect(item.confirmed_at).toBe("2026-02-22T12:01:30Z");
      expect(item.tournament).toEqual({
        id: "tournament-1",
        name: "KL Open Rapid 2026",
        start_date: "2026-03-15",
        end_date: "2026-03-16",
        timezone: "Asia/Singapore",
        venue_name: "Kuala Lumpur Convention Centre",
        venue_state: "Kuala Lumpur",
        format: { type: "rapid", system: "swiss", rounds: 7 },
        time_control: {
          base_minutes: 10,
          increment_seconds: 5,
          delay_seconds: 0,
        },
        status: "published",
      });
    });

    it("falls back to the platform timezone when the venue's is unsupported", async () => {
      setQueryResult([
        makeRegistration({
          tournaments: {
            ...makeRegistration().tournaments,
            timezone: "Mars/Olympus_Mons",
          },
        }),
      ]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(json.data[0].tournament.timezone).toBe("Asia/Kuala_Lumpur");
    });

    it("reads entry_fee_cents from the registration's own fee row", async () => {
      setQueryResult([
        makeRegistration({ fee: { tier: "titled_players", amount_cents: 0 } }),
      ]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(json.data[0].tier).toBe("titled_players");
      expect(json.data[0].entry_fee_cents).toBe(0);
    });

    it("shows what the current line charged once there is one", async () => {
      setQueryResult([
        makeRegistration({
          fee: { tier: "standard", amount_cents: 5000 },
          current_payment: { gross_amount_cents: 4000 },
        }),
      ]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].entry_fee_cents).toBe(4000);
    });

    it.each([
      [4000, true, "someone else", null],
      [0, false, "another payer", { payer_user_id: "other" }],
      [4000, true, "the caller", { payer_user_id: appIdFor(AUTHENTICATED_USER.id) }],
    ])(
      "says whether a reschedule is refundable (%i: %s) and paid by the caller (%s)",
      async (gross, refundable, who, checkout_attempt) => {
        const reg = makeRegistration({
          current_payment: { gross_amount_cents: gross, checkout_attempt },
        });
        setQueryResult([reg]);
        mockReschedulesFor.mockResolvedValueOnce(
          new Map([[reg.id, { open: true, choice: null }]]),
        );

        const json = await (await GET(makeRequest())).json();

        expect(json.data[0].reschedule).toEqual({
          open: true,
          choice: null,
          refundable,
          paid_by_me: who === "the caller",
        });
      },
    );

    it("offers a charged-back player no refund", async () => {
      const reg = makeRegistration({
        current_payment: { gross_amount_cents: 4000 },
        refunds: [
          {
            created_at: "2026-03-10T00:00:00Z",
            checkout_refund: {
              processed_at: null,
              failed_at: null,
            },
            payment_id: 71,
            amount_cents: 4000,
            note: null,
          },
        ],
      });
      setQueryResult([reg]);
      mockReschedulesFor.mockResolvedValueOnce(
        new Map([[reg.id, { open: true, choice: null }]]),
      );
      mockRpc.mockImplementation((fn: string) =>
        Promise.resolve({
          data:
            fn === "charged_back_registrations"
              ? [{ registration_id: reg.id, dispute_lost: false }]
              : [],
          error: null,
        }),
      );

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].reschedule.refundable).toBe(false);
      expect(json.data[0].refunds).toEqual([]);
    });

    it("passes the cancellation reason through", async () => {
      setQueryResult([
        makeRegistration({
          status: "cancelled",
          cancellation_reason: "payment_failed",
        }),
      ]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0]).toMatchObject({
        status: "cancelled",
        cancellation_reason: "payment_failed",
      });
    });

    it("has no refund when none was issued", async () => {
      setQueryResult([makeRegistration({ refunds: [] })]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].refunds).toEqual([]);
    });

    it("leaves out the refund of an extra payment, which isn't for the entry", async () => {
      setQueryResult([
        makeRegistration({
          refunds: [
            {
              payment_id: 70,
              amount_cents: 5500,
              note: null,
              created_at: "2026-03-10T00:00:00Z",
              checkout_refund: {
                processed_at: null,
                failed_at: null,
              },
            },
          ],
        }),
      ]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].refunds).toEqual([]);
    });

    it("returns the refund's state, amount and dates", async () => {
      setQueryResult([
        makeRegistration({
          tournaments: { ...makeRegistration().tournaments, status: "cancelled" },
          refunds: [
            {
              payment_id: 71,
              amount_cents: 5500,
              note: null,
              created_at: "2026-03-10T00:00:00Z",
              checkout_refund: {
                processed_at: "2026-03-11T00:00:00Z",
                failed_at: null,
              },
            },
          ],
        }),
      ]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].refunds).toEqual([
        {
          state: "refunded",
          amount_cents: 5500,
          note: null,
          created_at: "2026-03-10T00:00:00Z",
          processed_at: "2026-03-11T00:00:00Z",
        },
      ]);
    });

    it.each([
      ["part of the fee", 3000, true],
      ["the rest of it too", 8000, false],
    ])(
      "lists several refunds oldest first, after %s was refunded",
      async (_label, total, refundable) => {
        const refund = (amount_cents: number, day: string) => ({
          payment_id: 71,
          amount_cents,
          note: day === "10" ? "Fee set too high" : null,
          created_at: `2026-03-${day}T00:00:00Z`,
          checkout_refund: { processed_at: null, failed_at: null },
        });
        const reg = makeRegistration({
          current_payment: { gross_amount_cents: 8000 },
          refunds: [refund(total - 1000, "12"), refund(1000, "10")],
        });
        setQueryResult([reg]);
        mockReschedulesFor.mockResolvedValueOnce(
          new Map([[reg.id, { open: true, choice: null }]]),
        );

        const json = await (await GET(makeRequest())).json();

        expect(json.data[0].refunds).toMatchObject([
          { amount_cents: 1000, note: "Fee set too high" },
          { amount_cents: total - 1000, note: null },
        ]);
        expect(json.data[0].reschedule.refundable).toBe(refundable);
      },
    );

    it.each([
      ["processing", null],
      ["failed", "2026-03-10T01:00:00Z"],
    ])("reports a pending refund as %s", async (state, failedAt) => {
      setQueryResult([
        makeRegistration({
          refunds: [
            {
              payment_id: 71,
              amount_cents: 5500,
              note: null,
              created_at: "2026-03-10T00:00:00Z",
              checkout_refund: {
                processed_at: null,
                failed_at: failedAt,
              },
            },
          ],
        }),
      ]);

      const json = await (await GET(makeRequest())).json();

      expect(json.data[0].refunds[0].state).toBe(state);
    });

    it("returns empty data array when there are no registrations", async () => {
      setQueryResult([]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.data).toEqual([]);
    });
  });

  describe("status filter", () => {
    it("applies status filter when provided", async () => {
      setQueryResult([]);
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?status=confirmed",
      );

      await GET(req);

      const inMock = mockRegistrationsBuilder.in as ReturnType<typeof vi.fn>;
      expect(inMock).toHaveBeenCalledWith("status", ["confirmed"]);
    });

    it("accepts comma-separated status values", async () => {
      setQueryResult([]);
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?status=confirmed,pending_payment",
      );

      await GET(req);

      const inMock = mockRegistrationsBuilder.in as ReturnType<typeof vi.fn>;
      expect(inMock).toHaveBeenCalledWith("status", [
        "confirmed",
        "pending_payment",
      ]);
    });

    it("returns 400 for invalid status value", async () => {
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?status=invalid_status",
      );

      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("does not apply status filter when not provided", async () => {
      setQueryResult([]);

      await GET(makeRequest());

      const inMock = mockRegistrationsBuilder.in as ReturnType<typeof vi.fn>;
      expect(inMock).not.toHaveBeenCalledWith("status", expect.anything());
    });
  });

  describe("sorting", () => {
    function regWithStart(id: string, startDate: string, registeredAt: string) {
      return makeRegistration({
        id,
        created_at: registeredAt,
        tournaments: {
          ...makeRegistration().tournaments,
          start_date: startDate,
        },
      });
    }

    it("defaults to sorting by tournament start_date ascending", async () => {
      // DB returns rows in created_at-desc order; the API re-sorts by start_date.
      setQueryResult([
        regWithStart("reg-aug", "2026-08-10", "2026-02-01T00:00:00Z"),
        regWithStart("reg-jul", "2026-07-05", "2026-01-01T00:00:00Z"),
      ]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(json.data.map((r: { id: string }) => r.id)).toEqual([
        "reg-jul",
        "reg-aug",
      ]);
    });

    it("sorts descending when order=desc", async () => {
      setQueryResult([
        regWithStart("reg-jul", "2026-07-05", "2026-01-01T00:00:00Z"),
        regWithStart("reg-aug", "2026-08-10", "2026-02-01T00:00:00Z"),
      ]);
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?sort=start_date&order=desc",
      );

      const res = await GET(req);
      const json = await res.json();

      expect(json.data.map((r: { id: string }) => r.id)).toEqual([
        "reg-aug",
        "reg-jul",
      ]);
    });

    it("breaks start_date ties by most recently registered first", async () => {
      // Same start_date; DB base order is created_at desc, preserved by the
      // stable sort so the newer registration stays on top.
      setQueryResult([
        regWithStart("reg-new", "2026-07-05", "2026-03-01T00:00:00Z"),
        regWithStart("reg-old", "2026-07-05", "2026-01-01T00:00:00Z"),
      ]);

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(json.data.map((r: { id: string }) => r.id)).toEqual([
        "reg-new",
        "reg-old",
      ]);
    });

    it("can sort by created_at when requested", async () => {
      setQueryResult([
        regWithStart("reg-aug", "2026-08-10", "2026-01-01T00:00:00Z"),
        regWithStart("reg-jul", "2026-07-05", "2026-02-01T00:00:00Z"),
      ]);
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?sort=created_at&order=asc",
      );

      const res = await GET(req);
      const json = await res.json();

      expect(json.data.map((r: { id: string }) => r.id)).toEqual([
        "reg-aug",
        "reg-jul",
      ]);
    });

    it("returns 400 for invalid sort field", async () => {
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?sort=invalid_field",
      );

      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 for invalid order value", async () => {
      const req = makeRequest(
        "http://localhost/api/v1/me/registrations?order=sideways",
      );

      const res = await GET(req);
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("error handling", () => {
    it("returns 500 when Supabase returns an error", async () => {
      setQueryResult(null, { message: "DB connection failed" });

      const res = await GET(makeRequest());
      const json = await res.json();

      expect(res.status).toBe(500);
      expect(json.error.code).toBe("INTERNAL_ERROR");
      expect(json.error.message).toBe(INTERNAL_ERROR_MESSAGE);
    });
  });
});
