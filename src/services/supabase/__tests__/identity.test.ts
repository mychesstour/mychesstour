import { beforeEach, describe, expect, it, vi } from "vitest";

vi.unmock("@/services/supabase/identity");

const { mockMaybeSingle, mockEq, mockFrom } = vi.hoisted(() => {
  const mockMaybeSingle = vi.fn();
  const mockEq = vi.fn(() => ({ maybeSingle: mockMaybeSingle }));
  const mockSelect = vi.fn(() => ({ eq: mockEq }));
  const mockFrom = vi.fn(() => ({ select: mockSelect }));
  return { mockMaybeSingle, mockEq, mockFrom };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import { lookupAppPlayerId, lookupAppUserId } from "../identity";

const AUTH_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const APP_ID = AUTH_ID;
const PLAYER_ID = "bbbbbbbb-0000-0000-0000-000000000002";

describe("lookupAppUserId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("resolves the auth id to the users row with that id", async () => {
    mockMaybeSingle.mockResolvedValue({ data: { id: APP_ID }, error: null });

    await expect(lookupAppUserId(AUTH_ID)).resolves.toBe(APP_ID);
  });

  it("matches the users primary key, which is the auth id", async () => {
    mockMaybeSingle.mockResolvedValue({ data: { id: APP_ID }, error: null });

    await lookupAppUserId(AUTH_ID);

    expect(mockFrom).toHaveBeenCalledWith("users");
    expect(mockEq).toHaveBeenCalledWith("id", AUTH_ID);
  });

  it("returns null when no record is linked to the auth id", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });

    await expect(lookupAppUserId(AUTH_ID)).resolves.toBeNull();
  });

  it("returns null and logs when the lookup errors", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: { message: "connection reset" },
    });

    await expect(lookupAppUserId(AUTH_ID)).resolves.toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("lookupAppPlayerId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("resolves an account to its own player row", async () => {
    mockMaybeSingle.mockResolvedValue({ data: { id: PLAYER_ID }, error: null });

    await expect(lookupAppPlayerId(APP_ID)).resolves.toBe(PLAYER_ID);
    expect(mockFrom).toHaveBeenCalledWith("player_profiles");
    expect(mockEq).toHaveBeenCalledWith("user_id", APP_ID);
  });

  it("returns null and logs when the lookup errors", async () => {
    mockMaybeSingle.mockResolvedValue({
      data: null,
      error: { message: "connection reset" },
    });

    await expect(lookupAppPlayerId(APP_ID)).resolves.toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});
