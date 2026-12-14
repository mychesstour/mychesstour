import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NOINDEX } from "@/lib/seo/indexing";

vi.mock("@/components/NavBar", () => ({ default: () => null }));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/app/[locale]/profile/_components/PublicProfile", () => ({
  default: () => null,
}));
const mockGetPublicProfile = vi.hoisted(() => vi.fn());
vi.mock("@/app/[locale]/profile/_data/getPublicProfile", () => ({
  getPublicProfile: mockGetPublicProfile,
}));

import { metadata as authMetadata } from "../auth/layout";
import { metadata as registerMetadata } from "../tournaments/[slug]/register/layout";
import { generateMetadata as thankYouMetadata } from "../prize-funding/thank-you/page";
import { generateMetadata as profileMetadata } from "../profile/[playerId]/page";
import { generateMetadata as archiveMetadata } from "../tournaments/archived/page";

const APP = join(process.cwd(), "src", "app", "[locale]");

function pagesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "__tests__") return [];
    if (statSync(path).isDirectory()) return pagesUnder(path);
    return name === "page.tsx" ? [path] : [];
  });
}

function definesRobots(file: string): boolean {
  return /\brobots\s*:/.test(readFileSync(file, "utf8"));
}

describe("pages kept out of search results (#653)", () => {
  it("marks every /auth page noindex through the auth layout", () => {
    expect(authMetadata.robots).toEqual(NOINDEX);
    const pages = pagesUnder(join(APP, "auth"));
    expect(pages.length).toBeGreaterThanOrEqual(6);
    for (const page of pages) expect(definesRobots(page)).toBe(false);
  });

  it("marks the register, success and failure pages noindex through the register layout", () => {
    expect(registerMetadata.robots).toEqual(NOINDEX);
    const pages = pagesUnder(join(APP, "tournaments", "[slug]", "register"));
    expect(pages.length).toBe(3);
    for (const page of pages) expect(definesRobots(page)).toBe(false);
  });

  it("marks the tournament archive noindex", async () => {
    expect((await archiveMetadata()).robots).toEqual(NOINDEX);
  });

  it("marks the sponsor thank-you page noindex", async () => {
    expect((await thankYouMetadata()).robots).toEqual(NOINDEX);
  });

  it("marks a public player profile noindex, found or not", async () => {
    const params = Promise.resolve({ playerId: "u1" });
    mockGetPublicProfile.mockResolvedValueOnce({
      first_name: "Aina",
      last_name: "Rahman",
    });
    expect((await profileMetadata({ params })).robots).toEqual(NOINDEX);
    mockGetPublicProfile.mockResolvedValueOnce(null);
    expect((await profileMetadata({ params })).robots).toEqual(NOINDEX);
  });

  it.each([
    "page.tsx",
    "changelogs/page.tsx",
    "organizations/page.tsx",
    "terms/page.tsx",
    "privacy/page.tsx",
  ])("leaves %s to the root layout's index, follow", (page) => {
    expect(definesRobots(join(APP, page))).toBe(false);
  });
});
