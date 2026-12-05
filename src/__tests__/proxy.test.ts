import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockCreateServerClient, mockGetClaims } = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockGetClaims: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockCreateServerClient,
}));

import { proxy } from "../proxy";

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
    expect(res.headers.get("x-middleware-rewrite")).toBe(`${SITE}/coming-soon`);
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("keeps the server action POST on / going to the coming-soon page", async () => {
    const res = await proxy(
      request("/", "POST", { origin: SITE, "next-action": "abc123" }),
    );
    expect(res.headers.get("x-middleware-rewrite")).toBe(`${SITE}/coming-soon`);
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
    const res = await proxy(request("/tournaments", "GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("proxy X-Robots-Tag (#653)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("marks every response on a non-production deploy noindex", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "staging");
    const page = await proxy(request("/tournaments", "GET"));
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
      new NextRequest("https://www.mychesstour.com/tournaments", {
        headers: { host: "www.mychesstour.com" },
      }),
    );
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});
