import { beforeEach, expect, it, vi } from "vitest";

const { result } = vi.hoisted(() => ({
  result: { data: null as unknown, error: null as unknown },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => result }) }),
    }),
  }),
}));

import { profileClaimRequestedAt } from "../requested-at";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

it("reads when the player last asked", async () => {
  result.data = { profile_claim_requested_at: "2026-12-30T17:00:00Z" };
  expect(await profileClaimRequestedAt("u-1")).toBe("2026-12-30T17:00:00Z");
});

it("says nothing was sent when the date can't be read", async () => {
  result.data = null;
  result.error = { message: "down" };
  expect(await profileClaimRequestedAt("u-1")).toBeNull();
  expect(console.error).toHaveBeenCalled();
});
