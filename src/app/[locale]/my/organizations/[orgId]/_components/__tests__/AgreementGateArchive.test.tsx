// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { HISTORY } = vi.hoisted(() => ({
  HISTORY: [
    { version: "2027-01-15", changes: { en: ["Payouts move to T+5"], ms: [] } },
    { version: "2026-12-09", changes: { en: ["What it covers"], ms: [] } },
  ],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/lib/reference/legal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reference/legal")>();
  return {
    ...actual,
    ORGANIZER_AGREEMENT_HISTORY: HISTORY,
    ORGANIZER_AGREEMENT_VERSION: HISTORY[0].version,
    acceptedLegalVersionPath: (_document: string, version: string | null) =>
      version !== null && actual.versionPeriod(HISTORY, version)
        ? `/organizer-agreement/${version}`
        : null,
  };
});

import AgreementGate from "../AgreementGate";

afterEach(cleanup);

const renderGate = (agreementVersion: string | null) =>
  render(
    <AgreementGate
      organizationId="bbbbbbbb-0000-0000-0000-000000000001"
      agreementVersion={agreementVersion}
    />,
  );

describe("AgreementGate and the archived agreement", () => {
  it("links the version the organization accepted to its archived page", () => {
    renderGate("2026-12-09");
    expect(
      screen.getByText("What changed since version 2026-12-09"),
    ).toBeTruthy();
    const link = screen.getByRole("link", {
      name: "Read the version you accepted (2026-12-09)",
    });
    expect(link.getAttribute("href")).toContain(
      "/organizer-agreement/2026-12-09",
    );
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("offers no link for wording from before the archive", () => {
    renderGate("2026-11-18");
    expect(screen.queryByText(/Read the version you accepted/)).toBeNull();
  });

  it("offers no link when nothing was ever accepted", () => {
    renderGate(null);
    expect(screen.queryByText(/Read the version you accepted/)).toBeNull();
  });
});
