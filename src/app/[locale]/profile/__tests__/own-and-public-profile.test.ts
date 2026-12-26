import { beforeEach, describe, expect, it, vi } from "vitest";

const { player, eq, getAppPlayerId, redirect } = vi.hoisted(() => ({
  player: { data: null as Record<string, unknown> | null },
  eq: vi.fn(),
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
vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          eq(table, column, value);
          return table === "players"
            ? { maybeSingle: async () => ({ data: player.data, error: null }) }
            : Promise.resolve({ count: 3 });
        },
      }),
    }),
  },
}));

import ProfilePage from "../page";
import { getPublicProfile } from "../_data/getPublicProfile";

const row = (deleted_at: string | null) => ({
  id: "player-1",
  first_name: "Ann",
  last_name: "Tan",
  account: { deleted_at },
});

beforeEach(() => vi.clearAllMocks());

describe("getPublicProfile", () => {
  it("returns a live player's profile, and a dependent's", async () => {
    player.data = row(null);
    expect(await getPublicProfile("player-1")).toMatchObject({
      first_name: "Ann",
      tournaments_joined: 3,
    });
    player.data = { ...row(null), account: null };
    expect(await getPublicProfile("player-1")).not.toBeNull();
  });

  it("returns nothing once the account is soft-deleted", async () => {
    player.data = row("2026-12-01T00:00:00Z");
    expect(await getPublicProfile("player-1")).toBeNull();
  });
});

describe("own profile page", () => {
  it("loads the profile by the caller's player id, not their account id", async () => {
    getAppPlayerId.mockResolvedValue("player-1");
    player.data = row(null);
    await ProfilePage();
    expect(eq).toHaveBeenCalledWith("players", "id", "player-1");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a visitor with no player to sign in", async () => {
    getAppPlayerId.mockResolvedValue(null);
    await expect(ProfilePage()).rejects.toThrow("redirect /auth/login");
  });
});
