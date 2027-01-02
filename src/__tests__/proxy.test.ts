import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockCreateServerClient, mockGetClaims } = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockGetClaims: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockCreateServerClient,
}));

import { config, proxy } from "../proxy";

const SITE = "https://staging.mychesstour.com";
const ADMIN = "https://admin.staging.mychesstour.com";
const EVIL = "https://evil.example";

function request(
  path: string,
  method: string,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`${SITE}${path}`, {
    method,
    headers: { host: "staging.mychesstour.com", ...headers },
  });
}

const originalSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
  mockGetClaims.mockResolvedValue({ data: null });
  mockCreateServerClient.mockReturnValue({
    auth: { getClaims: mockGetClaims },
  });
});

afterEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = originalSiteUrl;
});

describe("proxy origin policy (#614)", () => {
  it("refuses a cross-site form POST to an API route before touching the session", async () => {
    const res = await proxy(
      request("/api/v1/tournaments/merdeka-open/checkout", "POST", {
        origin: EVIL,
        "content-type": "application/x-www-form-urlencoded",
      }),
    );
    expect(res.status).toBe(403);
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("answers a preflight from an allowed origin without touching the session", async () => {
    const res = await proxy(
      request("/api/v1/profile", "OPTIONS", {
        origin: ADMIN,
        "access-control-request-method": "PATCH",
      }),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(ADMIN);
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("lets same-origin app traffic through", async () => {
    const res = await proxy(
      request("/api/v1/profile", "PATCH", { origin: SITE }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toBe("Origin");
    expect(mockGetClaims).toHaveBeenCalled();
  });

  it("adds CORS headers to an allowed cross-origin request", async () => {
    const res = await proxy(
      request("/api/v1/tournaments", "GET", { origin: ADMIN }),
    );
    expect(res.headers.get("access-control-allow-origin")).toBe(ADMIN);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it.each(["/api/v1/webhooks/chip", "/api/v1/cron/refunds"])(
    "leaves %s to its own caller verification",
    async (path) => {
      const res = await proxy(request(path, "POST"));
      expect(res.status).toBe(200);
      expect(res.headers.get("vary")).toBeNull();
    },
  );

  it("does not add CORS headers to pages", async () => {
    const res = await proxy(request("/", "GET", { origin: ADMIN }));
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("proxy pre-launch mode (#822)", () => {
  beforeEach(() => {
    vi.stubEnv("PRE_LAUNCH", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serves the coming-soon page at / without touching the session", async () => {
    const res = await proxy(request("/", "GET"));
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      `${SITE}/en/coming-soon`,
    );
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("keeps the server action POST on / going to the coming-soon page", async () => {
    const res = await proxy(
      request("/", "POST", { origin: SITE, "next-action": "abc123" }),
    );
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      `${SITE}/en/coming-soon`,
    );
  });

  it.each([
    "/tournaments",
    "/tournaments/merdeka-open/register",
    "/auth/login",
    "/admin",
    "/coming-soon",
  ])("sends %s to /", async (path) => {
    const res = await proxy(request(path, "GET"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${SITE}/`);
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("answers other API routes with a 404", async () => {
    const res = await proxy(request("/api/v1/tournaments", "GET"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "NOT_FOUND", message: "Not found" },
    });
  });

  it.each(["/api/v1/webhooks/chip", "/api/v1/cron/refunds", "/robots.txt"])(
    "lets %s through",
    async (path) => {
      const res = await proxy(request(path, "POST"));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      expect(res.headers.get("location")).toBeNull();
    },
  );

  it("still refuses a cross-site API write before the 404", async () => {
    const res = await proxy(
      request("/api/v1/tournaments/merdeka-open/checkout", "POST", {
        origin: EVIL,
        "content-type": "application/x-www-form-urlencoded",
      }),
    );
    expect(res.status).toBe(403);
  });

  it("leaves the app alone when PRE_LAUNCH is anything but 'true'", async () => {
    vi.stubEnv("PRE_LAUNCH", "");
    const res = await proxy(request("/en/tournaments", "GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("proxy X-Robots-Tag (#653)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("marks every response on a non-production deploy noindex", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
    const page = await proxy(request("/en/tournaments", "GET"));
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const refused = await proxy(
      request("/api/v1/tournaments/merdeka-open/checkout", "POST", {
        origin: EVIL,
        "content-type": "application/x-www-form-urlencoded",
      }),
    );
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("leaves production responses alone", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    const res = await proxy(
      new NextRequest("https://www.mychesstour.com/en/tournaments", {
        headers: { host: "www.mychesstour.com" },
      }),
    );
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});

describe("proxy locale routing (#892)", () => {
  function signedIn() {
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: "user-1", amr: [{ method: "password" }] } },
    });
  }

  it("sends / to /en by default", async () => {
    const res = await proxy(request("/", "GET"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${SITE}/en`);
  });

  it("sends / to /ms for a Malay browser", async () => {
    const res = await proxy(
      request("/", "GET", { "accept-language": "ms-MY,ms;q=0.9,en;q=0.5" }),
    );
    expect(res.headers.get("location")).toBe(`${SITE}/ms`);
  });

  it("prefers the saved language over the browser's", async () => {
    const res = await proxy(
      request("/privacy", "GET", {
        "accept-language": "en",
        cookie: "NEXT_LOCALE=ms",
      }),
    );
    expect(res.headers.get("location")).toBe(`${SITE}/ms/privacy`);
  });

  it("serves a prefixed page in place and remembers its language", async () => {
    const res = await proxy(request("/ms/privacy", "GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("NEXT_LOCALE")?.value).toBe("ms");
  });

  it("advertises the other language with hreflang links", async () => {
    const res = await proxy(request("/en/privacy", "GET"));
    const link = res.headers.get("link") ?? "";
    expect(link).toContain(
      `<${SITE}/en/privacy>; rel="alternate"; hreflang="en"`,
    );
    expect(link).toContain(
      `<${SITE}/ms/privacy>; rel="alternate"; hreflang="ms"`,
    );
  });

  it.each(["/api/v1/tournaments", "/robots.txt"])(
    "leaves %s unprefixed",
    async (path) => {
      const res = await proxy(request(path, "GET"));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    },
  );

  it("leaves /admin unprefixed for a signed-in user", async () => {
    signedIn();
    const res = await proxy(request("/admin/dashboard", "GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("sends a signed-out visitor to the login page in their language", async () => {
    const res = await proxy(request("/ms/my", "GET"));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/ms/auth/login");
    expect(location.searchParams.get("redirectTo")).toBe("/my");
  });

  it("sends a signed-out admin visit to the login page in the saved language", async () => {
    const res = await proxy(
      request("/admin/payouts", "GET", { cookie: "NEXT_LOCALE=ms" }),
    );
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/ms/auth/login");
    expect(location.searchParams.get("redirectTo")).toBe("/admin/payouts");
  });

  it("sends a signed-in user away from a guest-only page in their language", async () => {
    signedIn();
    const res = await proxy(request("/ms/auth/login", "GET"));
    expect(res.headers.get("location")).toBe(`${SITE}/ms`);
  });

  it("lets a signed-in user reset a password they forgot (#1319)", async () => {
    signedIn();
    const res = await proxy(request("/en/auth/forgot-password", "GET"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("keeps the signup verify step gated under a prefix", async () => {
    const res = await proxy(request("/ms/auth/signup/verify", "GET"));
    expect(res.headers.get("location")).toBe(`${SITE}/ms/auth/signup`);
  });

  it("keeps password updates to recovery sessions under a prefix", async () => {
    const res = await proxy(request("/en/auth/update-password", "GET"));
    expect(res.headers.get("location")).toBe(`${SITE}/en/auth/forgot-password`);
  });
});

describe("proxy matcher (#757)", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it("leaves the PostHog relay to its route handler", () => {
    expect(matcher.test("/relay/i/v0/e/")).toBe(false);
    expect(matcher.test("/relay/static/web-vitals.js")).toBe(false);
  });

  it("still runs on pages and the API", () => {
    expect(matcher.test("/en/tournaments")).toBe(true);
    expect(matcher.test("/relayed")).toBe(true);
    expect(matcher.test("/api/v1/changelog")).toBe(true);
  });
});

describe("proxy trailing slash (#757)", () => {
  it("drops a trailing slash with a permanent redirect, keeping the query", async () => {
    const res = await proxy(request("/en/tournaments/?page=2", "GET"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${SITE}/en/tournaments?page=2`);
  });

  it("redirects repeated trailing slashes once", async () => {
    const res = await proxy(request("/api/v1/changelog//", "GET"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${SITE}/api/v1/changelog`);
  });

  it("leaves the root alone", async () => {
    const res = await proxy(request("/", "GET"));
    expect(res.status).not.toBe(308);
  });
});
