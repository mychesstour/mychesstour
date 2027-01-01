import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";

// ---------------------------------------------------------------------------
// Mocks — use vi.hoisted so variables are available when factories run
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  getLoginLock: vi.fn(),
  recordLoginFailure: vi.fn(),
  clearLoginAttempts: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  redirect: vi.fn(),
  maybeSingle: vi.fn(),
  cookieSet: vi.fn(),
  cookieDelete: vi.fn(),
  createClient: vi.fn(),
  sendSignupVerificationCode: vi.fn(),
  sendDeletionEmails: vi.fn(),
}));

vi.mock("@/services/accounts/notify", () => ({
  sendAccountDeletionEmails: mocks.sendDeletionEmails,
}));

vi.mock("@/services/rate-limit/auth", () => ({
  getLoginLock: mocks.getLoginLock,
  recordLoginFailure: mocks.recordLoginFailure,
  clearLoginAttempts: mocks.clearLoginAttempts,
  LOGIN_LOCK_SECONDS: 900,
}));

vi.mock("@/services/auth/verification-code", () => ({
  sendSignupVerificationCode: mocks.sendSignupVerificationCode,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    set: mocks.cookieSet,
    delete: mocks.cookieDelete,
  }),
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: mocks.maybeSingle,
        })),
      })),
    })),
  },
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));

import { login } from "../_actions/login";
import { INITIAL_LOGIN_STATE } from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeFormData(data: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.append(k, v);
  return fd;
}

const VALID = {
  email: "user@example.com",
  password: "anypassword",
  keepSignedIn: "on",
};

beforeEach(() => {
  vi.clearAllMocks();
  // Default: account not locked, user is verified
  mocks.getLoginLock.mockResolvedValue(0);
  mocks.maybeSingle.mockResolvedValue({
    data: { verified_at: "2026-11-01T00:00:00Z" },
  });
  mocks.createClient.mockResolvedValue({
    auth: {
      signInWithPassword: mocks.signInWithPassword,
      signOut: mocks.signOut,
    },
  });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("login action", () => {
  // --- INITIAL_LOGIN_STATE export -------------------------------------------

  it("exports INITIAL_LOGIN_STATE with correct shape", () => {
    expect(INITIAL_LOGIN_STATE).toEqual({
      error: null,
      attemptsRemaining: null,
      locked: false,
      lockedSeconds: null,
    });
  });

  // --- Validation errors (no Redis / Supabase calls) -----------------------

  it("returns error when email is empty", async () => {
    const fd = makeFormData({ email: "", password: "pw", keepSignedIn: "on" });
    const result = await login(INITIAL_LOGIN_STATE, fd);
    expect(result.error).toMatch(/email/i);
    expect(mocks.getLoginLock).not.toHaveBeenCalled();
  });

  it("returns error when password is empty", async () => {
    const fd = makeFormData({ email: "user@example.com", password: "" });
    const result = await login(INITIAL_LOGIN_STATE, fd);
    expect(result.error).toMatch(/password/i);
    expect(mocks.getLoginLock).not.toHaveBeenCalled();
  });

  it("returns error when email is invalid", async () => {
    const fd = makeFormData({ email: "not-an-email", password: "pw" });
    const result = await login(INITIAL_LOGIN_STATE, fd);
    expect(result.error).toBeDefined();
    expect(result.locked).toBe(false);
  });

  it("sends a waiting deletion email after a sign-in, and none after a failed one", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { message: "Invalid login credentials" },
    });
    mocks.recordLoginFailure.mockResolvedValue(4);
    await login(INITIAL_LOGIN_STATE, makeFormData(VALID));
    await runAfterCallbacks();
    expect(mocks.sendDeletionEmails).not.toHaveBeenCalled();

    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });
    await login(INITIAL_LOGIN_STATE, makeFormData(VALID));
    await runAfterCallbacks();
    expect(mocks.sendDeletionEmails).toHaveBeenCalledWith("u-1");
  });

  // --- Account already locked -----------------------------------------------

  it("returns locked state when account is already locked", async () => {
    mocks.getLoginLock.mockResolvedValue(840);

    const fd = makeFormData(VALID);
    const result = await login(INITIAL_LOGIN_STATE, fd);

    expect(result.locked).toBe(true);
    expect(result.lockedSeconds).toBe(840);
    expect(result.attemptsRemaining).toBe(0);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  // --- Auth failures (rate limiting) ----------------------------------------

  it("returns remaining attempts after first failed attempt", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });
    mocks.recordLoginFailure.mockResolvedValue(4);

    const fd = makeFormData(VALID);
    const result = await login(INITIAL_LOGIN_STATE, fd);

    expect(result.error).toMatch(/incorrect email or password/i);
    expect(result.attemptsRemaining).toBe(4);
    expect(result.locked).toBe(false);
  });

  it("returns correct remaining attempts after multiple failures", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });
    mocks.recordLoginFailure.mockResolvedValue(2);

    const fd = makeFormData(VALID);
    const result = await login(INITIAL_LOGIN_STATE, fd);

    expect(result.attemptsRemaining).toBe(2);
    expect(result.locked).toBe(false);
  });

  it("locks account after max attempts (5th failure)", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });
    mocks.recordLoginFailure.mockResolvedValue(0);

    const fd = makeFormData(VALID);
    const result = await login(INITIAL_LOGIN_STATE, fd);

    expect(result.locked).toBe(true);
    expect(result.lockedSeconds).toBe(900);
    expect(result.attemptsRemaining).toBe(0);
  });

  it("counts the failure against the email", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });
    mocks.recordLoginFailure.mockResolvedValue(4);

    const fd = makeFormData(VALID);
    await login(INITIAL_LOGIN_STATE, fd);

    expect(mocks.recordLoginFailure).toHaveBeenCalledWith("user@example.com");
  });

  // --- Unverified account (correct password) --------------------------------

  it("signals needsVerification instead of an error when the account is unverified", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });
    mocks.maybeSingle.mockResolvedValue({
      data: { verified_at: null, locale: "ms" },
    });

    const fd = makeFormData(VALID);
    const result = await login(INITIAL_LOGIN_STATE, fd);

    expect(result.needsVerification).toBe(true);
    expect(result.error).toBeNull();
    expect(result.locked).toBe(false);
    // Signed out, a fresh code sent, the verify-step cookie set, and NOT redirected
    expect(mocks.signOut).toHaveBeenCalled();
    expect(mocks.sendSignupVerificationCode).toHaveBeenCalledWith(
      "user@example.com",
      "ms",
    );
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "signup_step",
      "verify",
      expect.objectContaining({ httpOnly: true }),
    );
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("signs out with local scope and clears attempt keys on the unverified path", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });
    mocks.maybeSingle.mockResolvedValue({ data: { verified_at: null } });

    await login(INITIAL_LOGIN_STATE, makeFormData(VALID));

    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
    // attempts + lock cleared even though we don't redirect
    expect(mocks.clearLoginAttempts).toHaveBeenCalledWith("user@example.com");
  });

  it("still proceeds to needsVerification if sending the code throws", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });
    mocks.maybeSingle.mockResolvedValue({ data: { verified_at: null } });
    mocks.sendSignupVerificationCode.mockRejectedValue(new Error("email down"));

    const result = await login(INITIAL_LOGIN_STATE, makeFormData(VALID));

    expect(result.needsVerification).toBe(true);
    expect(mocks.cookieSet).toHaveBeenCalled();
  });

  // --- Successful login ------------------------------------------------------

  it("clears attempt keys and redirects on successful login", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    const fd = makeFormData(VALID);
    await login(INITIAL_LOGIN_STATE, fd);

    expect(mocks.clearLoginAttempts).toHaveBeenCalledWith("user@example.com");
    expect(mocks.redirect).toHaveBeenCalledWith("/en");
  });

  it("switches to the language saved on the account", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });
    mocks.maybeSingle.mockResolvedValue({
      data: { verified_at: "2026-11-01T00:00:00Z", locale: "ms" },
    });

    await login(
      INITIAL_LOGIN_STATE,
      makeFormData({ ...VALID, redirectTo: "/en/tournaments?page=2" }),
    );

    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "NEXT_LOCALE",
      "ms",
      expect.objectContaining({ path: "/", maxAge: 60 * 60 * 24 * 365 }),
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/ms/tournaments?page=2");
  });

  it("keeps the page's language when the account has none saved", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    await login(
      INITIAL_LOGIN_STATE,
      makeFormData({ ...VALID, redirectTo: "/my/registrations" }),
    );

    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "NEXT_LOCALE",
      "en",
      expect.anything(),
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/en/my/registrations");
  });

  // --- "Keep me signed in" -------------------------------------------------

  it("uses a persistent session and clears the marker when keepSignedIn is on", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    await login(
      INITIAL_LOGIN_STATE,
      makeFormData({ ...VALID, keepSignedIn: "on" }),
    );

    expect(mocks.createClient).toHaveBeenCalledWith({ sessionOnly: false });
    expect(mocks.cookieDelete).toHaveBeenCalledWith("mct_session_only");
    expect(mocks.cookieSet).not.toHaveBeenCalledWith(
      "mct_session_only",
      expect.anything(),
      expect.anything(),
    );
  });

  it("uses a session-only client and sets the marker when keepSignedIn is off", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    const fd = new FormData();
    fd.append("email", VALID.email);
    fd.append("password", VALID.password);
    // keepSignedIn omitted → unchecked
    await login(INITIAL_LOGIN_STATE, fd);

    expect(mocks.createClient).toHaveBeenCalledWith({ sessionOnly: true });
    expect(mocks.cookieSet).toHaveBeenCalledWith("mct_session_only", "1", {
      sameSite: "lax",
      path: "/",
    });
  });

  it("calls supabase signInWithPassword with correct credentials", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    const fd = makeFormData(VALID);
    await login(INITIAL_LOGIN_STATE, fd);

    expect(mocks.signInWithPassword).toHaveBeenCalledWith({
      email: VALID.email,
      password: VALID.password,
    });
  });

  it("handles missing email key in FormData (passes empty string)", async () => {
    const fd = new FormData();
    fd.append("password", "anypassword");
    const result = await login(INITIAL_LOGIN_STATE, fd);
    expect(result.error).toMatch(/email/i);
    expect(mocks.getLoginLock).not.toHaveBeenCalled();
  });

  it("handles missing password key in FormData (passes empty string)", async () => {
    const fd = new FormData();
    fd.append("email", "user@example.com");
    const result = await login(INITIAL_LOGIN_STATE, fd);
    expect(result.error).toMatch(/password/i);
    expect(mocks.getLoginLock).not.toHaveBeenCalled();
  });

  it("trims whitespace from email before using it", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "u-1" } },
      error: null,
    });

    const fd = makeFormData({
      email: "  user@example.com  ",
      password: "anypassword",
    });
    await login(INITIAL_LOGIN_STATE, fd);

    expect(mocks.signInWithPassword).toHaveBeenCalledWith(
      expect.objectContaining({ email: "user@example.com" }),
    );
  });
});
