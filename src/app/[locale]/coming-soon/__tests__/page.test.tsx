import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { mockNotFound } = vi.hoisted(() => ({
  mockNotFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: mockNotFound }));
vi.mock("next/server", () => ({
  connection: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../_components/WaitlistForm", () => ({
  default: () => <form data-testid="waitlist" />,
}));
vi.mock("../_components/BuildProgress", () => ({ default: () => null }));

import ComingSoonPage from "../page";

describe("ComingSoonPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is a 404 unless the site is in pre-launch mode", async () => {
    vi.stubEnv("PRE_LAUNCH", "");
    await expect(ComingSoonPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mockNotFound).toHaveBeenCalled();
  });

  it("renders every feature card, the waitlist form and the progress section", async () => {
    vi.stubEnv("PRE_LAUNCH", "true");
    const html = renderToStaticMarkup(await ComingSoonPage());
    for (const title of [
      "Browse Tournaments",
      "Register &amp; Pay Online",
      "One Player Profile",
      "For Parents",
      "For Organizers",
      "More Coming Soon",
    ]) {
      expect(html).toContain(title);
    }
    expect(html.match(/<svg/g)).toHaveLength(6);
    expect(html).toContain('data-testid="waitlist"');
    expect(html).toContain('id="progress"');
  });
});
