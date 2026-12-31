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
    players: makeBuilder(),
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
    await loadRoster(TOUR_ID, "rapid", "MY");

    expect(mockRpc).toHaveBeenCalledWith(
      "expire_stale_pending_payments",
      expect.objectContaining({ p_tournament_id: TOUR_ID }),
    );
    expect(builders.registrations.in).toHaveBeenCalledWith("status", [
      "confirmed",
      "pending_payment",
    ]);
    expect(
      (builders.registrations.order as ReturnType<typeof vi.fn>).mock.calls,
    ).toEqual([
      ["confirmed_at", { ascending: true, nullsFirst: false }],
      ["created_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
  });

  it("still loads when the sweep fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });

    const result = await loadRoster(TOUR_ID, "rapid", "MY");
    expect(result).toEqual({ ok: true, entries: [] });
  });

  it("fails rather than list charged-back players as eligible", async () => {
    mockRpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "charged_back_registrations"
          ? { data: null, error: { message: "boom" } }
          : { data: null, error: null },
      ),
    );
    expect(await loadRoster(TOUR_ID, "rapid", "MY")).toEqual({
      ok: false,
      context: "charged_back_registrations",
      error: { message: "boom" },
    });
  });

  it("joins each registration to its player, dated by payment or, until paid, by checkout", async () => {
    mockRpc.mockImplementation((fn: string) =>
      Promise.resolve({
        data:
          fn === "charged_back_registrations"
            ? [{ registration_id: "r1", dispute_lost: true }]
            : null,
        error: null,
      }),
    );
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          player_id: ALICE,
          fee: { tier: "standard" },
          status: "confirmed",
          created_at: "2026-11-01T02:00:00+00:00",
          confirmed_at: "2026-11-05T02:00:00+00:00",
          player: {
            first_name: "Alice",
            last_name: "Tan",
            mct_id: "MY10000001",
            gender: "female",
            date_of_birth: "2008-03-14",
            nationality: "MY",
            oku_verified: true,
            fide_id: 5701234,
            fide_rating_verified: true,
            national_rating_ids: [
              {
                country: "MY",
                national_rating_id: 1234,
                verified: true,
                current: { rating: 1690 },
              },
            ],
            fide: {
              standard: 1800,
              rapid: 1750,
              blitz: null,
            },
            fide_player: {
              name: "Tan, Alice",
              title: "WFM",
              federation: "FID",
            },
          },
        },
        {
          id: "r2",
          player_id: BOB,
          fee: { tier: "age_based" },
          status: "pending_payment",
          created_at: "2026-11-02T02:00:00+00:00",
          confirmed_at: null,
          player: {
            first_name: "Bob",
            last_name: "Lim",
            mct_id: null,
            fide_id: 35700001,
          },
        },
      ],
      error: null,
    };

    const result = await loadRoster(TOUR_ID, "rapid", "MY");

    expect(result).toEqual({
      ok: true,
      entries: [
        {
          index: 1,
          registration_id: "r1",
          player_id: ALICE,
          first_name: "Alice",
          last_name: "Tan",
          mct_id: "MY10000001",
          title: "WFM",
          gender: "female",
          date_of_birth: "2008-03-14",
          nationality: "MY",
          is_oku: true,
          fide_id: 5701234,
          fide_rating_verified: true,
          fide_federation: "FID",
          fide_rating: 1750,
          national_rating_id: 1234,
          national_rating_verified: true,
          national_rating: 1690,
          tier: "standard",
          status: "confirmed",
          charged_back: true,
          dispute_lost: true,
          registered_at: "2026-11-05T02:00:00+00:00",
        },
        {
          index: 2,
          registration_id: "r2",
          player_id: BOB,
          first_name: "Bob",
          last_name: "Lim",
          mct_id: null,
          title: null,
          gender: null,
          date_of_birth: null,
          nationality: null,
          is_oku: false,
          fide_id: 35700001,
          fide_rating_verified: false,
          fide_federation: null,
          fide_rating: null,
          national_rating_id: null,
          national_rating_verified: false,
          national_rating: null,
          tier: "age_based",
          status: "pending_payment",
          charged_back: false,
          dispute_lost: false,
          registered_at: "2026-11-02T02:00:00+00:00",
        },
      ],
    });
  });

  it.each([
    ["the ID isn't verified", false, "Tan, Alice"],
    ["the ID is listed under another name", true, "Lim, Bob"],
  ])("gives no FIDE federation when %s", async (_, verified, name) => {
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          player_id: ALICE,
          fee: { tier: "standard" },
          status: "confirmed",
          created_at: "2026-11-01T02:00:00+00:00",
          confirmed_at: "2026-11-05T02:00:00+00:00",
          player: {
            first_name: "Alice",
            last_name: "Tan",
            fide_id: 5701234,
            fide_rating_verified: verified,
            fide_player: { name, title: null, federation: "FID" },
          },
        },
      ],
      error: null,
    };
    expect(await loadRoster(TOUR_ID, "rapid", "MY")).toMatchObject({
      entries: [{ fide_federation: null }],
    });
  });

  it("reads the national rating ID of the tournament's country only", async () => {
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          player_id: ALICE,
          fee: { tier: "standard" },
          status: "confirmed",
          created_at: "2026-11-01T02:00:00+00:00",
          player: {
            first_name: "Alice",
            last_name: "Tan",
            national_rating_ids: [
              {
                country: "MY",
                national_rating_id: 1234,
                verified: true,
                current: { rating: 1690 },
              },
            ],
          },
        },
      ],
      error: null,
    };
    expect(await loadRoster(TOUR_ID, "rapid", "SG")).toMatchObject({
      entries: [
        {
          national_rating_id: null,
          national_rating_verified: false,
          national_rating: null,
        },
      ],
    });
  });

  it.each([null, false])(
    "only an approved OKU card counts, not oku_verified = %s",
    async (okuVerified) => {
      builders.registrations.result = {
        data: [
          {
            id: "r1",
            player_id: ALICE,
            fee: { tier: "standard" },
            status: "confirmed",
            created_at: "2026-11-01T02:00:00+00:00",
            player: { oku_verified: okuVerified },
          },
        ],
        error: null,
      };

      const result = await loadRoster(TOUR_ID, "rapid", "MY");
      expect(result.ok && result.entries[0].is_oku).toBe(false);
    },
  );

  it("never reads the OKU card, contact or bank details", async () => {
    builders.registrations.result = {
      data: [
        {
          id: "r1",
          player_id: ALICE,
          fee: { tier: "standard" },
          status: "confirmed",
          created_at: "2026-11-01T02:00:00+00:00",
        },
      ],
      error: null,
    };
    await loadRoster(TOUR_ID, "rapid", "MY");

    const columns = (
      builders.registrations.select as ReturnType<typeof vi.fn>
    ).mock.calls.join(",");
    expect(columns).not.toMatch(
      /oku_verifications|document_path|review_note|email|bank|avatar/,
    );
  });

  it("reads the players through the registrations, in one query", async () => {
    await loadRoster(TOUR_ID, "rapid", "MY");
    expect(mockFrom).not.toHaveBeenCalledWith("users");
    expect(mockFrom).not.toHaveBeenCalledWith("players");
  });

  it.each(["registrations"] as const)(
    "fails rather than return a partial roster when %s can't be read",
    async (table) => {
      builders.registrations.result = {
        data: [
          {
            id: "r1",
            player_id: ALICE,
            fee: { tier: "standard" },
            status: "confirmed",
            created_at: "2026-11-01T02:00:00+00:00",
          },
        ],
        error: null,
      };
      const error = { message: "db down" };
      builders[table].result = { data: null, error };

      const result = await loadRoster(TOUR_ID, "rapid", "MY");
      expect(result).toEqual({ ok: false, context: table, error });
    },
  );
});

describe("loadRoster audit scope (#470)", () => {
  it("expires stale payments as housekeeping: its own label, no actor", async () => {
    let headers: Headers | undefined;
    mockRpc.mockImplementationOnce(async () => {
      headers = new Headers(withAuditHeaders()?.headers);
      return { data: null, error: null };
    });

    await runWithAuditContext(
      "tournament.manage",
      () => loadRoster(TOUR_ID, "standard", "MY"),
      ALICE,
    );

    expect(headers?.get("x-audit-context")).toBe("payment.expire-stale");
    expect(headers?.has("x-audit-actor")).toBe(false);
  });
});
