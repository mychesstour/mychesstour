import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const HISTORY = [
  { version: "2027-01-15", changes: { en: [], ms: [] } },
  { version: "2026-12-09", changes: { en: [], ms: [] } },
];

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

vi.mock("@/lib/reference/legal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reference/legal")>();
  const base = "/terms";
  return {
    ...actual,
    currentLegalVersion: () => HISTORY[0].version,
    legalVersionPeriod: (_document: string, version: string) =>
      actual.versionPeriod(HISTORY, version),
    supersededLegalVersions: () => [
      { version: "2026-12-09", from: "2026-12-09", until: "2027-01-15" },
    ],
    legalPath: (_document: string, version?: string) =>
      version === undefined || version === HISTORY[0].version
        ? base
        : `${base}/${version}`,
  };
});

vi.mock("../versions", () => {
  const body = (text: string) => ({
    en: () => <p>{text}</p>,
    ms: () => <p>{text}</p>,
  });
  const bodies: Record<string, ReturnType<typeof body>> = {
    "2027-01-15": body("Current wording"),
    "2026-12-09": body("Earlier wording"),
  };
  return {
    legalBody: (_document: string, version: string) => bodies[version] ?? null,
  };
});

import LegalPage, { legalMetadata } from "../LegalPage";

const render = async (version?: string) =>
  renderToStaticMarkup(await LegalPage({ document: "terms", version }));

describe("LegalPage", () => {
  it("renders the current version with links to the earlier ones", async () => {
    const html = await render();
    expect(html).toContain("Current wording");
    expect(html).toContain("Effective Date: 15 January 2027");
    expect(html).not.toContain("was in force");
    expect(html).toContain("Previous versions");
    expect(html).toContain('href="/terms/2026-12-09"');
    expect(html).toContain(
      "Version 2026-12-09, in force 9 December 2026 – 15 January 2027",
    );
  });

  it("renders a superseded version with the dates it was in force", async () => {
    const html = await render("2026-12-09");
    expect(html).toContain("Earlier wording");
    expect(html).toContain("Effective Date: 9 December 2026");
    expect(html).toContain(
      "This version was in force from 9 December 2026 until 15 January 2027.",
    );
    expect(html).toContain('href="/terms"');
    expect(html).not.toContain("Previous versions");
  });

  it("sends the current version's own URL to the document's page", async () => {
    await expect(render("2027-01-15")).rejects.toThrow("NEXT_REDIRECT /terms");
  });

  it("is a 404 for a version that was never published", async () => {
    await expect(render("2026-11-18")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(render("constructor")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("keeps archived versions out of search results", async () => {
    expect((await legalMetadata("terms")).robots).toBeUndefined();
    const archived = await legalMetadata("terms", "2026-12-09");
    expect(archived.title).toBe("Terms of Service, version 2026-12-09");
    expect(archived.robots).toMatchObject({ index: false });
  });
});
