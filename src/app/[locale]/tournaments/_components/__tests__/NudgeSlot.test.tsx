// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { mockClaims, mockProfile } = vi.hoisted(() => ({
  mockClaims: vi.fn(),
  mockProfile: vi.fn(),
}));

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockClaims,
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mockProfile }) }),
    }),
  }),
}));

import NudgeSlot from "../NudgeSlot";

const COMPLETE = {
  date_of_birth: "1990-01-01",
  gender: "female",
  nationality: "MY",
  id_last4: "5678",
};

const CLAIM = "Claim your old profile →";
const PROFILE = "Complete profile →";

async function shownLinks(profile: Partial<typeof COMPLETE> | null) {
  mockProfile.mockResolvedValue({ data: profile });
  render(await NudgeSlot());
  return screen.queryAllByRole("link").map((link) => link.textContent);
}

beforeEach(() => {
  window.localStorage.clear();
  mockClaims.mockResolvedValue({ id: "user-1" });
});

afterEach(cleanup);

describe("NudgeSlot", () => {
  it("offers the claim first while there is no identity document", async () => {
    const links = await shownLinks({ ...COMPLETE, id_last4: undefined });
    expect(links).toEqual([CLAIM, PROFILE]);
  });

  it("stops offering the claim once an identity document is saved", async () => {
    const links = await shownLinks({ ...COMPLETE, gender: undefined });
    expect(links).toEqual([PROFILE]);
  });

  it("shows nothing for a complete profile", async () => {
    expect(await shownLinks(COMPLETE)).toEqual([]);
  });

  it("shows nothing when signed out", async () => {
    mockClaims.mockResolvedValue(null);
    expect(await shownLinks(null)).toEqual([]);
    expect(mockProfile).not.toHaveBeenCalled();
  });
});
