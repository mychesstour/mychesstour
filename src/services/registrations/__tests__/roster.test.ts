import { beforeEach, describe, expect, it, vi } from "vitest";

const { builders, mockFrom, mockRpc } = vi.hoisted(() => {
  function makeBuilder() {
    const b: Record<string, unknown> & {
      result: { data: unknown; error: unknown };
    } = { result: { data: null, error: null } };
    for (const m of ["select", "eq", "in", "order"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) => Promise.resolve(b.result).then(onfulfilled, onrejected);
    return b;
  }

  const builders = {
    registrations: makeBuilder(),
    users: makeBuilder(),
    player_profiles: makeBuilder(),
  };

  return {
    builders,
    mockFrom: vi.fn((table: keyof typeof builders) => builders[table]),
    mockRpc: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

import {
  loadRoster,
  pickFideRating,
  rosterDisplayName,
  type RosterEntry,
} from "../roster";
import {
  runWithAuditContext,
  withAuditHeaders,
} from "@/services/supabase/audit-context";

const TOUR_ID = "cccccccc-0000-0000-0000-000000000001";
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "aaaaaaaa-0000-0000-0000-000000000002";

beforeEach(() => {
  vi.clearAllMocks();
  for (const b of Object.values(builders)) {
    b.result = { data: [], error: null };
  }
  mockRpc.mockResolvedValue({ data: null, error: null });
});

describe("pickFideRating", () => {
  const all = { standard: 1800, rapid: 1750, blitz: 1700 };

  it("uses the rating for the tournament's time control", () => {
    expect(pickFideRating(all, "standard")).toBe(1800);
    expect(pickFideRating(all, "rapid")).toBe(1750);
    expect(pickFideRating(all, "blitz")).toBe(1700);
  });

  it("falls back to slower time controls, never faster", () => {
    const only = (r: Partial<typeof all>) => ({
      standard: null,
      rapid: null,
      blitz: null,
      ...r,
    });
    expect(pickFideRating(only({ standard: 1800 }), "blitz")).toBe(1800);
    expect(pickFideRating(only({ rapid: 1750 }), "blitz")).toBe(1750);
    expect(pickFideRating(only({ blitz: 1700 }), "rapid")).toBeNull();
    expect(pickFideRating(only({ rapid: 1750 }), "standard")).toBeNull();
  });

  it("is null for an unrated player", () => {
    expect(pickFideRating(null, "rapid")).toBeNull();
  });
});

describe("rosterDisplayName", () => {
  const base = { first_name: "Alice", last_name: "Tan" } as RosterEntry;

  it("joins first and last name", () => {
    expect(rosterDisplayName(base)).toBe("Alice Tan");
  });

  it("says Unknown for a player whose account is gone", () => {
    expect(
      rosterDisplayName({ ...base, first_name: null, last_name: null }),
    ).toBe("Unknown");
  });
});

describe("loadRoster", () => {
  it("sweeps lapsed checkouts before reading the live registrations", async () => {
    await loadRoster(TOUR_ID, "rapid");

    expect(mockRpc).toHaveBeenCalledWith(
      "expire_stale_pending_payments",
      expect.objectContaining({ p_tournament_id: TOUR_ID }),
    );
    expect(builders.registrations.in).toHaveBeenCalledWith("status", [
      "confirmed",
      "pending_payment",
    ]);
    expect(builders.registrations.order).toHaveBeenCalledWith("registered_at", {
      ascending: true,
    });
  });

  it("still loads when the sweep fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    const result = await loadRoster(TOUR_ID, "rapid");
    expect(result).toEqual({ ok: true, entries: [] });
  });

  it("joins each registration to its player, in registration order", async () => {
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          user_id: ALICE,
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-11-01T02:00:00+00:00",
        },
        {
          id: "r2",
          user_id: BOB,
          fee_tier: "junior",
          status: "pending_payment",
          registered_at: "2026-11-02T02:00:00+00:00",
        },
      ],
      error: null,
    };
    builders.users.result = {
      data: [
        { id: ALICE, first_name: "Alice", last_name: "Tan" },
        { id: BOB, first_name: "Bob", last_name: "Lim" },
      ],
      error: null,
    };
    builders.player_profiles.result = {
      data: [
        {
          user_id: ALICE,
          title: "WFM",
          gender: "female",
          date_of_birth: "2008-03-14",
          nationality: "MY",
          oku_status: "verified",
          fide_id: 5701234,
          fide_standard_rating: 1800,
          fide_rapid_rating: 1750,
          fide_blitz_rating: null,
          mcf_id: 1234,
          national_rating: 1690,
        },
      ],
      error: null,
    };

    const result = await loadRoster(TOUR_ID, "rapid");

    expect(result).toEqual({
      ok: true,
      entries: [
        {
          index: 1,
          registration_id: "r1",
          user_id: ALICE,
          first_name: "Alice",
          last_name: "Tan",
          title: "WFM",
          gender: "female",
          date_of_birth: "2008-03-14",
          nationality: "MY",
          is_oku: true,
          fide_id: 5701234,
          fide_rating: 1750,
          mcf_id: 1234,
          national_rating: 1690,
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-11-01T02:00:00+00:00",
        },
        {
          index: 2,
          registration_id: "r2",
          user_id: BOB,
          first_name: "Bob",
          last_name: "Lim",
          title: null,
          gender: null,
          date_of_birth: null,
          nationality: null,
          is_oku: false,
          fide_id: null,
          fide_rating: null,
          mcf_id: null,
          national_rating: null,
          fee_tier: "junior",
          status: "pending_payment",
          registered_at: "2026-11-02T02:00:00+00:00",
        },
      ],
    });
  });

  it.each(["none", "pending", "rejected"])(
    "only a verified OKU status counts, not %s",
    async (okuStatus) => {
      builders.registrations.result = {
        data: [
          {
            id: "r1",
            user_id: ALICE,
            fee_tier: "standard",
            status: "confirmed",
            registered_at: "2026-11-01T02:00:00+00:00",
          },
        ],
        error: null,
      };
      builders.player_profiles.result = {
        data: [{ user_id: ALICE, oku_status: okuStatus }],
        error: null,
      };

      const result = await loadRoster(TOUR_ID, "rapid");
      expect(result.ok && result.entries[0].is_oku).toBe(false);
    },
  );

  it("never reads the OKU card, contact or bank details", async () => {
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          user_id: ALICE,
          fee_tier: "standard",
          status: "confirmed",
          registered_at: "2026-11-01T02:00:00+00:00",
        },
      ],
      error: null,
    };
    await loadRoster(TOUR_ID, "rapid");

    const columns = [
      ...(builders.users.select as ReturnType<typeof vi.fn>).mock.calls,
      ...(builders.player_profiles.select as ReturnType<typeof vi.fn>).mock
        .calls,
    ].join(",");
    expect(columns).not.toMatch(
      /oku_document|oku_rejection|oku_review|email|bank|avatar/,
    );
  });

  it("skips the player lookups when nobody has registered", async () => {
    await loadRoster(TOUR_ID, "rapid");
    expect(mockFrom).not.toHaveBeenCalledWith("users");
    expect(mockFrom).not.toHaveBeenCalledWith("player_profiles");
  });

  it.each(["registrations", "users", "player_profiles"] as const)(
    "fails rather than return a partial roster when %s can't be read",
    async (table) => {
      builders.registrations.result = {
        data: [
          {
            id: "r1",
            user_id: ALICE,
            fee_tier: "standard",
            status: "confirmed",
            registered_at: "2026-11-01T02:00:00+00:00",
          },
        ],
        error: null,
      };
      const error = { message: "db down" };
      builders[table].result = { data: null, error };

      const result = await loadRoster(TOUR_ID, "rapid");
      expect(result).toEqual({ ok: false, context: table, error });
    },
  );
});

describe("loadRoster audit scope (#470)", () => {
  it("expires stale payments as housekeeping: its own label, no actor", async () => {
    let headers: Headers | undefined;
    mockRpc.mockImplementation(async () => {
      headers = new Headers(withAuditHeaders()?.headers);
      return { data: null, error: null };
    });

    await runWithAuditContext(
      "tournament.manage",
      () => loadRoster(TOUR_ID, "standard"),
      ALICE,
    );

    expect(headers?.get("x-audit-context")).toBe("payment.expire-stale");
    expect(headers?.has("x-audit-actor")).toBe(false);
  });
});
