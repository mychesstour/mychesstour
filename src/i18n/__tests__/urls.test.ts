import { afterEach, describe, expect, it, vi } from "vitest";
import { pageUrl, siteOrigin } from "../urls";

describe("pageUrl", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("builds an absolute, prefixed page link", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.mychesstour.com");
    expect(pageUrl("/claim/abc")).toBe(
      "https://www.mychesstour.com/en/claim/abc",
    );
    expect(pageUrl("/settings", "ms")).toBe(
      "https://www.mychesstour.com/ms/settings",
    );
  });

  it("leaves admin links unprefixed", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.mychesstour.com");
    expect(pageUrl("/admin/payouts")).toBe(
      "https://www.mychesstour.com/admin/payouts",
    );
  });

  it("falls back to localhost", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", undefined);
    expect(siteOrigin()).toBe("http://localhost:3000");
  });
});
