// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LOGIN_COOKIE = "sb-proj-auth-token";
const MARKER = "mct_session_only";

const encode = (part: unknown) =>
  Buffer.from(JSON.stringify(part)).toString("base64url");

function session(name: string, expiresIn: number) {
  const expires_at = Math.floor(Date.now() / 1000) + expiresIn;
  const token = [{ alg: "HS256" }, { sub: "user-1", exp: expires_at }, name];
  return {
    access_token: token.map(encode).join("."),
    refresh_token: `refresh-${name}`,
    token_type: "bearer",
    expires_in: expiresIn,
    expires_at,
    user: { id: "user-1" },
  };
}

async function refreshInBrowser() {
  document.cookie = `${LOGIN_COOKIE}=base64-${encode(session("old", -60))}; path=/`;
  const write = vi.spyOn(document, "cookie", "set");

  const { createClient } = await import("../client");
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
  expect(data.session?.refresh_token).toBe("refresh-new");

  const saved = write.mock.calls
    .map(([cookie]) => cookie)
    .filter((cookie) => cookie.startsWith(`${LOGIN_COOKIE}=base64-`));
  expect(saved).toHaveLength(1);
  return { supabase, saved: saved[0] };
}

describe("createClient (browser)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLIC_KEY", "anon-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(session("new", 3600))),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const name of [LOGIN_COOKIE, MARKER]) {
      document.cookie = `${name}=; path=/; max-age=0`;
    }
  });

  it("saves a refreshed login until the browser closes, with the box unticked (#1280)", async () => {
    document.cookie = `${MARKER}=1; path=/`;
    const { saved } = await refreshInBrowser();
    expect(saved).not.toMatch(/max-age|expires/i);
  });

  it("saves a refreshed login for 400 days, with the box ticked", async () => {
    const { saved } = await refreshInBrowser();
    expect(saved).toMatch(/max-age=34560000/i);
  });

  it("deletes the login on sign-out, with the box unticked", async () => {
    document.cookie = `${MARKER}=1; path=/`;
    const { supabase } = await refreshInBrowser();
    await supabase.auth.signOut({ scope: "local" });
    expect(document.cookie).toBe(`${MARKER}=1`);
  });
});
