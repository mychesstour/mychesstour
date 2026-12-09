import { afterEach, describe, expect, it, vi } from "vitest";

const mockGet = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue({ get: mockGet }),
}));

import robots from "../robots";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("robots", () => {
  it.each([
    ["staging", "staging.mychesstour.com"],
    ["staging", "deploy-preview-12--staging-mychesstour.netlify.app"],
    ["production", "admin.mychesstour.com"],
  ])(
    "lets crawlers into a %s deploy on %s so they read its noindex (#653)",
    async (environment, host) => {
      vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", environment);
      mockGet.mockReturnValue(host);
      expect(await robots()).toEqual({
        rules: { userAgent: "*", allow: "/" },
      });
    },
  );

  it("allows the whole launched site", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.mychesstour.com");
    mockGet.mockReturnValue("www.mychesstour.com");
    expect(await robots()).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://www.mychesstour.com/sitemap.xml",
    });
  });

  it("advertises the sitemap on the configured site URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://mychesstour.example");
    mockGet.mockReturnValue("mychesstour.example");
    expect(await robots()).toMatchObject({
      sitemap: "https://mychesstour.example/sitemap.xml",
    });
  });

  it("allows only the coming-soon page in pre-launch mode", async () => {
    vi.stubEnv("PRE_LAUNCH", "true");
    vi.stubEnv("NEXT_PUBLIC_ENVIRONMENT", "production");
    mockGet.mockReturnValue("www.mychesstour.com");
    expect(await robots()).toEqual({
      rules: { userAgent: "*", allow: "/$", disallow: "/" },
    });
  });
});
