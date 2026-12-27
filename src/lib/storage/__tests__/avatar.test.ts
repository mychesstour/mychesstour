import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { avatarUrl, isOwnAvatarPath } from "../avatar";

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";

describe("avatarUrl", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds the public URL from the stored path", () => {
    expect(avatarUrl(`players/${PLAYER_ID}/1.png`)).toBe(
      `https://project.supabase.co/storage/v1/object/public/avatars/players/${PLAYER_ID}/1.png`,
    );
  });

  it("is null without a path", () => {
    expect(avatarUrl(null)).toBeNull();
    expect(avatarUrl("")).toBeNull();
  });
});

describe("isOwnAvatarPath", () => {
  it("accepts a file directly in the owner's folder", () => {
    expect(
      isOwnAvatarPath(`players/${PLAYER_ID}/1.png`, "players", PLAYER_ID),
    ).toBe(true);
  });

  it.each([
    `players/22222222-2222-4222-8222-222222222222/1.png`,
    `organizations/${PLAYER_ID}/1.png`,
    `players/${PLAYER_ID}/`,
    `players/${PLAYER_ID}/nested/1.png`,
    `players/${PLAYER_ID}/..`,
    `https://project.supabase.co/storage/v1/object/public/avatars/players/${PLAYER_ID}/1.png`,
    42,
    null,
  ])("refuses %j", (path) => {
    expect(isOwnAvatarPath(path, "players", PLAYER_ID)).toBe(false);
  });
});
