import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSitemap,
  isInSitemap,
  SITEMAP_STATIC_PATHS,
  type SitemapTournament,
} from "../sitemap";

const NOW = new Date("2026-12-09T04:00:00Z");

function tournament(
  overrides: Partial<SitemapTournament> = {},
): SitemapTournament {
  return {
    slug: "kl-open-2027",
    status: "published",
    timezone: "Asia/Kuala_Lumpur",
    end_date: "2027-01-20",
    updated_at: "2026-12-01T10:00:00+00:00",
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.mychesstour.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isInSitemap", () => {
  it.each([
    ["an upcoming published tournament", tournament()],
    ["one ending today", tournament({ end_date: "2026-12-09" })],
    ["one that ended 30 days ago", tournament({ end_date: "2026-11-09" })],
  ])("includes %s", (_label, t) => {
    expect(isInSitemap(t, NOW)).toBe(true);
  });

  it.each(["draft", "pending_funding", "cancelled"])(
    "excludes a %s tournament",
    (status) => {
      expect(isInSitemap(tournament({ status }), NOW)).toBe(false);
    },
  );

  it("excludes a tournament with no slug", () => {
    expect(isInSitemap(tournament({ slug: null }), NOW)).toBe(false);
  });

  it("excludes one that ended more than 30 days ago", () => {
    expect(isInSitemap(tournament({ end_date: "2026-11-08" }), NOW)).toBe(
      false,
    );
  });

  it("counts the 30 days from the venue's own date", () => {
    const lateEvening = new Date("2026-12-09T16:30:00Z");
    const endDate = "2026-11-09";
    expect(
      isInSitemap(
        tournament({ end_date: endDate, timezone: "Asia/Kuala_Lumpur" }),
        lateEvening,
      ),
    ).toBe(false);
    expect(
      isInSitemap(
        tournament({ end_date: endDate, timezone: "Asia/Jakarta" }),
        lateEvening,
      ),
    ).toBe(true);
  });
});

describe("buildSitemap", () => {
  it("lists every public page in both languages from NEXT_PUBLIC_SITE_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://staging.mychesstour.com");
    const urls = buildSitemap([], NOW).map((entry) => entry.url);

    expect(urls).toHaveLength(SITEMAP_STATIC_PATHS.length * 2);
    expect(urls).toEqual(
      expect.arrayContaining([
        "https://staging.mychesstour.com/en",
        "https://staging.mychesstour.com/ms",
        "https://staging.mychesstour.com/en/changelogs",
        "https://staging.mychesstour.com/ms/organizations",
        "https://staging.mychesstour.com/en/terms",
        "https://staging.mychesstour.com/ms/privacy",
        "https://staging.mychesstour.com/en/organizer-agreement",
      ]),
    );
  });

  it("never lists pages behind login, auth pages or profiles", () => {
    const urls = buildSitemap([tournament()], NOW).map((entry) => entry.url);
    for (const url of urls) {
      expect(url).not.toMatch(/\/(my|settings|auth|profile|admin)(\/|$)/);
      expect(url).not.toMatch(/\/register|thank-you/);
    }
  });

  it("lists a listed tournament in both languages with updated_at as lastModified", () => {
    const entries = buildSitemap([tournament()], NOW).filter((entry) =>
      entry.url.includes("/tournaments/"),
    );

    expect(entries).toEqual([
      {
        url: "https://www.mychesstour.com/en/tournaments/kl-open-2027",
        lastModified: "2026-12-01T10:00:00+00:00",
        alternates: {
          languages: {
            en: "https://www.mychesstour.com/en/tournaments/kl-open-2027",
            ms: "https://www.mychesstour.com/ms/tournaments/kl-open-2027",
          },
        },
      },
      {
        url: "https://www.mychesstour.com/ms/tournaments/kl-open-2027",
        lastModified: "2026-12-01T10:00:00+00:00",
        alternates: {
          languages: {
            en: "https://www.mychesstour.com/en/tournaments/kl-open-2027",
            ms: "https://www.mychesstour.com/ms/tournaments/kl-open-2027",
          },
        },
      },
    ]);
  });

  it("leaves out tournaments that are not listed", () => {
    const entries = buildSitemap(
      [
        tournament({ slug: "draft-one", status: "draft" }),
        tournament({ slug: "cancelled-one", status: "cancelled" }),
        tournament({ slug: "old-one", end_date: "2026-01-01" }),
      ],
      NOW,
    );
    expect(entries.some((entry) => entry.url.includes("/tournaments/"))).toBe(
      false,
    );
  });
});
