import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidRoute } from "@/test/appRoutes";

const { getPublicProfile, getAppPlayerId, notFound } = vi.hoisted(() => ({
  getPublicProfile: vi.fn(),
  getAppPlayerId: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not found");
  }),
}));

vi.mock("next/navigation", () => ({ notFound }));
vi.mock("@/components/NavBar", () => ({ default: () => null }));
vi.mock("@/services/supabase/permission", () => ({ getAppPlayerId }));
vi.mock("@/app/[locale]/profile/_data/getPublicProfile", () => ({
  getPublicProfile,
}));
vi.mock("@/app/[locale]/profile/_components/PublicProfile", () => ({
  default: ({
    profile,
    isOwner,
  }: {
    profile: { first_name: string };
    isOwner: boolean;
  }) => `${profile.first_name}, owner: ${isOwner}`,
}));

import PlayerProfilePage from "../page";

const render = async (playerId: string) =>
  renderToStaticMarkup(
    await PlayerProfilePage({ params: Promise.resolve({ playerId }) }),
  );

describe("a player's public profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPublicProfile.mockResolvedValue({ first_name: "Aina" });
    getAppPlayerId.mockResolvedValue(null);
  });

  it("shows the player in the address, to a signed-out visitor too", async () => {
    expect(await render("player-1")).toContain("Aina, owner: false");
    expect(getPublicProfile).toHaveBeenCalledWith("player-1");
  });

  it("knows when the visitor is looking at their own", async () => {
    getAppPlayerId.mockResolvedValue("player-1");
    expect(await render("player-1")).toContain("owner: true");
  });

  it("answers not found for an unknown player", async () => {
    getPublicProfile.mockResolvedValue(null);
    await expect(render("nobody")).rejects.toThrow("not found");
  });

  it("isn't at the old address, where only the player's own profile is", () => {
    expect(isValidRoute("/players/player-1")).toBe(true);
    expect(isValidRoute("/profile")).toBe(true);
    expect(isValidRoute("/profile/player-1")).toBe(false);
  });
});
