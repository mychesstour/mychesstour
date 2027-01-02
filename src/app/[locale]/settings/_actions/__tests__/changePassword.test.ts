import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

const mocks = vi.hoisted(() => ({
  claims: vi.fn(),
  check: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  lock: vi.fn(),
  recordFailure: vi.fn(),
  clearAttempts: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mocks.claims,
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: async () => ({
    auth: { updateUser: mocks.updateUser, signOut: mocks.signOut },
  }),
}));
vi.mock("@/services/auth/current-password", () => ({
  checkCurrentPassword: mocks.check,
}));
vi.mock("@/services/rate-limit/auth", () => ({
  getLoginLock: mocks.lock,
  recordLoginFailure: mocks.recordFailure,
  clearLoginAttempts: mocks.clearAttempts,
  LOGIN_LOCK_SECONDS: 900,
}));
vi.mock("@/services/accounts/notify", () => ({
  notifyPasswordChanged: mocks.notify,
}));

import { changePassword } from "../changePassword";

const submit = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  Object.entries({
    currentPassword: "Old-pass1",
    password: "New-pass1",
    confirmPassword: "New-pass1",
    ...fields,
  }).forEach(([name, value]) => form.append(name, value));
  return changePassword(form);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.claims.mockResolvedValue({ id: "u-1", email: "ada@x.my" });
  mocks.lock.mockResolvedValue(0);
  mocks.check.mockResolvedValue("correct");
  mocks.updateUser.mockResolvedValue({ error: null });
  mocks.signOut.mockResolvedValue({ error: null });
});

describe("changePassword", () => {
  it("changes the password, signs out the other sessions and emails the user", async () => {
    expect(await submit()).toEqual({
      changed: true,
      error: null,
      fieldErrors: {},
    });
    expect(mocks.check).toHaveBeenCalledWith("ada@x.my", "Old-pass1");
    expect(mocks.updateUser).toHaveBeenCalledWith({
      password: "New-pass1",
      current_password: "Old-pass1",
    });
    expect(mocks.signOut.mock.calls).toEqual([[{ scope: "others" }]]);
    expect(mocks.clearAttempts).toHaveBeenCalledWith("ada@x.my");
    await runAfterCallbacks();
    expect(mocks.notify.mock.calls).toEqual([["u-1"]]);
  });

  it("changes nothing when the current password is wrong, and counts the attempt", async () => {
    mocks.check.mockResolvedValue("wrong");
    mocks.recordFailure.mockResolvedValue(4);
    const result = await submit();
    expect(result.changed).toBe(false);
    expect(result.fieldErrors).toEqual({
      currentPassword: "That isn't your current password. 4 attempts left.",
    });
    expect(mocks.recordFailure).toHaveBeenCalledWith("ada@x.my");
    expect(mocks.updateUser).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("locks the form on the last wrong attempt", async () => {
    mocks.check.mockResolvedValue("wrong");
    mocks.recordFailure.mockResolvedValue(0);
    expect((await submit()).error).toContain("Try again in 15 minutes");
  });

  it("doesn't check the password at all while it's locked", async () => {
    mocks.lock.mockResolvedValue(61);
    expect((await submit()).error).toContain("Try again in 2 minutes");
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("doesn't count a check that couldn't be made", async () => {
    mocks.check.mockResolvedValue("failed");
    expect((await submit()).error).toContain("Something went wrong");
    expect(mocks.recordFailure).not.toHaveBeenCalled();
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    [{ currentPassword: "" }, "currentPassword", "Enter your current password"],
    [
      { password: "weak", confirmPassword: "weak" },
      "password",
      "Password does not meet the requirements",
    ],
    [
      { password: "Old-pass1", confirmPassword: "Old-pass1" },
      "password",
      "Your new password must be different from your current password.",
    ],
    [
      { confirmPassword: "Other-pass1" },
      "confirmPassword",
      "Passwords do not match",
    ],
  ])("refuses %o with its own message", async (fields, name, message) => {
    const result = await submit(fields);
    expect(result).toEqual({
      changed: false,
      error: null,
      fieldErrors: { [name]: message },
    });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it.each(["reauthentication_needed", "session_not_found"])(
    "asks the user to sign in again on %s",
    async (code) => {
      mocks.updateUser.mockResolvedValue({ error: { code, message: "no" } });
      expect((await submit()).error).toContain("sign in again");
      expect(mocks.signOut).not.toHaveBeenCalled();
    },
  );

  it("asks a signed-out visitor to sign in", async () => {
    mocks.claims.mockResolvedValue(null);
    expect((await submit()).error).toContain("sign in again");
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("still reports the change when signing out elsewhere fails", async () => {
    mocks.signOut.mockResolvedValue({ error: new Error("down") });
    expect((await submit()).changed).toBe(true);
    await runAfterCallbacks();
    expect(mocks.notify).toHaveBeenCalled();
  });
});
