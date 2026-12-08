// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TournamentTabs from "../TournamentTabs";

// ── next/navigation mock ───────────────────────────────────────

let mockTabParam: string | null = null;
const mockReplace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => "/tournaments/t1",
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? mockTabParam : null),
    toString: () => (mockTabParam ? `tab=${mockTabParam}` : ""),
  }),
}));

afterEach(() => {
  cleanup();
  mockTabParam = null;
  mockReplace.mockClear();
});

const detailsContent = (
  <div data-testid="details">Tournament Details Content</div>
);
const startingRankContent = (
  <div data-testid="starting-rank">Starting Rank Content</div>
);

// ── Initial rendering ──────────────────────────────────────────

describe("TournamentTabs — initial rendering", () => {
  it("renders the Tournament Details tab button", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    expect(screen.getByText("Tournament Details")).toBeDefined();
  });

  it("renders the Starting Rank tab button", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    expect(screen.getByText("Starting Rank")).toBeDefined();
  });

  it("shows details content by default when no tab param is set", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    expect(screen.getByTestId("details")).toBeDefined();
    expect(screen.queryByTestId("starting-rank")).toBeNull();
  });

  it("shows starting rank content when tab=starting-rank is in the URL", () => {
    mockTabParam = "starting-rank";
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    expect(screen.getByTestId("starting-rank")).toBeDefined();
    expect(screen.queryByTestId("details")).toBeNull();
  });

  it("falls back to details for an unrecognised tab param value", () => {
    mockTabParam = "unknown-tab";
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    expect(screen.getByTestId("details")).toBeDefined();
    expect(screen.queryByTestId("starting-rank")).toBeNull();
  });
});

// ── Tab interaction (router.replace calls) ─────────────────────

describe("TournamentTabs — tab interaction", () => {
  it("calls router.replace with ?tab=starting-rank when Starting Rank is clicked", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    fireEvent.click(screen.getByText("Starting Rank"));
    expect(mockReplace).toHaveBeenCalledWith(
      expect.stringContaining("tab=starting-rank"),
      expect.objectContaining({ scroll: false }),
    );
  });

  it("calls router.replace without tab param when Tournament Details is clicked", () => {
    mockTabParam = "starting-rank";
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    fireEvent.click(screen.getByText("Tournament Details"));
    expect(mockReplace).toHaveBeenCalledWith(
      expect.not.stringContaining("tab="),
      expect.objectContaining({ scroll: false }),
    );
  });

  it("calls router.replace when Tournament Details is clicked even from details tab", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    fireEvent.click(screen.getByText("Tournament Details"));
    expect(mockReplace).toHaveBeenCalledOnce();
  });
});

// ── Active tab styling ─────────────────────────────────────────

describe("TournamentTabs — active tab styling", () => {
  it("applies active styles to Tournament Details tab when no param is set", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    const detailsBtn = screen
      .getByText("Tournament Details")
      .closest("button")!;
    expect(detailsBtn.className).toContain("border-gold-bright");
    expect(detailsBtn.className).toContain("text-text-primary");
  });

  it("applies inactive styles to Starting Rank tab when no param is set", () => {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    const rankBtn = screen.getByText("Starting Rank").closest("button")!;
    expect(rankBtn.className).toContain("border-transparent");
    expect(rankBtn.className).toContain("text-text-muted");
  });

  it("applies active styles to Starting Rank tab when tab=starting-rank", () => {
    mockTabParam = "starting-rank";
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    const rankBtn = screen.getByText("Starting Rank").closest("button")!;
    expect(rankBtn.className).toContain("border-gold-bright");
    expect(rankBtn.className).toContain("text-text-primary");
  });

  it("applies inactive styles to Tournament Details tab when Starting Rank is active", () => {
    mockTabParam = "starting-rank";
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
    const detailsBtn = screen
      .getByText("Tournament Details")
      .closest("button")!;
    expect(detailsBtn.className).toContain("border-transparent");
  });
});

describe("TournamentTabs — accessibility", () => {
  function renderTabs() {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
      />,
    );
  }

  it("exposes a tablist with the selected tab and its panel", () => {
    renderTabs();
    expect(screen.getByRole("tablist").getAttribute("aria-label")).toBe(
      "Tournament sections",
    );
    const details = screen.getByRole("tab", { name: "Tournament Details" });
    const rank = screen.getByRole("tab", { name: "Starting Rank" });
    expect(details.getAttribute("aria-selected")).toBe("true");
    expect(rank.getAttribute("aria-selected")).toBe("false");
    expect(details.tabIndex).toBe(0);
    expect(rank.tabIndex).toBe(-1);
    const panel = screen.getByRole("tabpanel", { name: "Tournament Details" });
    expect(details.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.textContent).toBe("Tournament Details Content");
  });

  it("labels the panel with the Starting Rank tab when it is selected", () => {
    mockTabParam = "starting-rank";
    renderTabs();
    expect(
      screen.getByRole("tabpanel", { name: "Starting Rank" }).textContent,
    ).toBe("Starting Rank Content");
  });

  it.each([
    ["ArrowRight", "/tournaments/t1?tab=starting-rank"],
    ["ArrowLeft", "/tournaments/t1?tab=starting-rank"],
    ["End", "/tournaments/t1?tab=starting-rank"],
  ])("moves to the other tab with %s", (key, url) => {
    renderTabs();
    const details = screen.getByRole("tab", { name: "Tournament Details" });
    fireEvent.keyDown(details, { key });
    expect(mockReplace).toHaveBeenCalledWith(url, { scroll: false });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Starting Rank" }),
    );
  });

  it("goes back to the first tab with Home", () => {
    mockTabParam = "starting-rank";
    renderTabs();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Starting Rank" }), {
      key: "Home",
    });
    expect(mockReplace).toHaveBeenCalledWith("/tournaments/t1", {
      scroll: false,
    });
  });

  it("ignores other keys", () => {
    renderTabs();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Tournament Details" }), {
      key: "Enter",
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("TournamentTabs — Winners", () => {
  const winnersContent = <div data-testid="winners">Winners Content</div>;

  function renderWithWinners(withWinners: boolean) {
    render(
      <TournamentTabs
        tournamentDetailsContent={detailsContent}
        startingRankContent={startingRankContent}
        winnersContent={withWinners ? winnersContent : undefined}
      />,
    );
  }

  it("has no Winners tab until a winner is recorded", () => {
    renderWithWinners(false);
    expect(screen.queryByRole("tab", { name: "Winners" })).toBeNull();
  });

  it("shows the Winners tab and its content when selected", () => {
    mockTabParam = "winners";
    renderWithWinners(true);
    expect(
      screen
        .getByRole("tab", { name: "Winners" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("winners")).toBeTruthy();
  });

  it("falls back to the details when ?tab=winners has nothing to show", () => {
    mockTabParam = "winners";
    renderWithWinners(false);
    expect(screen.getByTestId("details")).toBeTruthy();
  });

  it("opens the Winners tab from the tab bar", () => {
    renderWithWinners(true);
    fireEvent.click(screen.getByRole("tab", { name: "Winners" }));
    expect(mockReplace).toHaveBeenCalledWith("/tournaments/t1?tab=winners", {
      scroll: false,
    });
  });

  it("wraps from the last tab to the first with ArrowRight", () => {
    mockTabParam = "winners";
    renderWithWinners(true);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Winners" }), {
      key: "ArrowRight",
    });
    expect(mockReplace).toHaveBeenCalledWith("/tournaments/t1", {
      scroll: false,
    });
  });
});
