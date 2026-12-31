import { beforeEach, describe, expect, it, vi } from "vitest";

const { player, eq, select, getAppPlayerId, redirect } = vi.hoisted(() => ({
  player: {
    data: null as Record<string, unknown> | null,
    facts: null as Record<string, unknown> | null,
  },
  eq: vi.fn(),
  select: vi.fn(),
  getAppPlayerId: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/i18n/server", () => ({ localePath: async (p: string) => p }));
vi.mock("@/components/NavBar", () => ({ default: () => null }));
vi.mock("@/app/[locale]/my/_components/PlayerDashboardShell", () => ({
  default: () => null,
}));
vi.mock("../_components/PublicProfile", () => ({ default: () => null }));
vi.mock("@/services/supabase/permission", () => ({ getAppPlayerId }));
vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({
    from: (table: string) => ({
      select: (columns: string) => {
        select(columns);
        return {
          eq: (column: string, value: string) => {
            eq(table, column, value);
            return {
              maybeSingle: async () => ({ data: player.data, error: null }),
            };
          },
        };
      },
    }),
    rpc: () => ({ maybeSingle: async () => ({ data: player.facts }) }),
  }),
}));

import ProfilePage from "../page";
import { getPublicProfile } from "../_data/getPublicProfile";

const ROW = {
  id: "player-1",
  first_name: "Ann",
  last_name: "Tan",
};

beforeEach(() => vi.clearAllMocks());

describe("getPublicProfile", () => {
  it("returns a player's profile with their public facts", async () => {
    player.data = ROW;
    player.facts = { age: 26, tournaments_joined: 3 };
    expect(await getPublicProfile("player-1")).toMatchObject({
      first_name: "Ann",
      age: 26,
      tournaments_joined: 3,
    });
  });

  it("has no OKU status, and doesn't ask for it", async () => {
    player.data = ROW;
    expect(Object.keys((await getPublicProfile("player-1"))!)).not.toContain(
      "is_oku",
    );
    expect(select.mock.calls.flat().join()).not.toMatch(/oku/i);
  });

  it("shows each country's national rating ID and rating, once confirmed", async () => {
    const malaysian = {
      country: "MY",
      national_rating_id: 261200098,
      verified: true,
      current: { rating: 1500 },
    };
    player.data = {
      ...ROW,
      national_rating_ids: [
        {
          ...malaysian,
          country: "SG",
          national_rating_id: 77,
          verified: false,
        },
        malaysian,
      ],
    };
    expect((await getPublicProfile("player-1"))?.national_rating_ids).toEqual([
      {
        country: "MY",
        national_rating_id: 261200098,
        verified: true,
        rating: 1500,
      },
    ]);
  });

  it("returns nothing for a player the public can't see", async () => {
    player.data = null;
    expect(await getPublicProfile("player-1")).toBeNull();
  });
});

describe("own profile page", () => {
  it("loads the profile by the caller's player id, not their account id", async () => {
    getAppPlayerId.mockResolvedValue("player-1");
    player.data = ROW;
    await ProfilePage();
    expect(eq).toHaveBeenCalledWith("players", "id", "player-1");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a visitor with no player to sign in", async () => {
    getAppPlayerId.mockResolvedValue(null);
    await expect(ProfilePage()).rejects.toThrow("redirect /auth/login");
  });
});
