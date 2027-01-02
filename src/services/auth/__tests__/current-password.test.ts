import { AuthApiError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { signInWithPassword, signOut } = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/services/supabase/anon", () => ({
  createAnonClient: () => ({ auth: { signInWithPassword, signOut } }),
}));

import { checkCurrentPassword } from "../current-password";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("checkCurrentPassword", () => {
  it("ends only the session the check opened", async () => {
    signInWithPassword.mockResolvedValue({ error: null });
    expect(await checkCurrentPassword("ada@x.my", "pw")).toBe("correct");
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: "ada@x.my",
      password: "pw",
    });
    expect(signOut.mock.calls).toEqual([[{ scope: "local" }]]);
  });

  it("tells a wrong password from a check that failed", async () => {
    signInWithPassword.mockResolvedValue({
      error: new AuthApiError("no", 400, "invalid_credentials"),
    });
    expect(await checkCurrentPassword("ada@x.my", "pw")).toBe("wrong");
    signInWithPassword.mockResolvedValue({
      error: new AuthApiError("slow down", 429, "over_request_rate_limit"),
    });
    expect(await checkCurrentPassword("ada@x.my", "pw")).toBe("failed");
    expect(signOut).not.toHaveBeenCalled();
  });
});
