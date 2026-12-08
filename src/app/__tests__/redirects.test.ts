import { describe, expect, it, vi } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";

// withSentryConfig only adds build-time source-map upload; pass the config through.
vi.mock("@sentry/nextjs/config", () => ({
  withSentryConfig: (config: unknown) => config,
}));

import nextConfig from "../../../next.config";

async function findRedirect(source: string) {
  const redirects = (await nextConfig.redirects?.()) ?? [];
  return redirects.find((r) => r.source === source);
}

describe("next.config redirects", () => {
  it("permanently redirects the old /tournaments list to the home page in each locale", async () => {
    const redirect = await findRedirect("/:locale(en|ms)/tournaments");
    expect(redirect).toMatchObject({
      destination: "/:locale",
      permanent: true,
    });
  });

  // Same matcher Next uses for custom routes, so this checks real matching
  // rather than the literal source string.
  const matches = getPathMatch("/:locale(en|ms)/tournaments", {
    strict: true,
  });

  it.each(["/en/tournaments", "/ms/tournaments"])(
    "matches the exact %s path",
    (path) => {
      expect(matches(path)).not.toBe(false);
    },
  );

  it("does not match an unsupported locale", () => {
    expect(matches("/fr/tournaments")).toBe(false);
  });

  it.each([
    "/en/tournaments/archived",
    "/en/tournaments/kl-open-2026",
    "/en/tournaments/kl-open-2026/register",
    "/en/tournaments/kl-open-2026/register/success",
    "/en/tournaments/kl-open-2026/register/failure",
  ])("does not redirect %s", (path) => {
    expect(matches(path)).toBe(false);
  });
});
