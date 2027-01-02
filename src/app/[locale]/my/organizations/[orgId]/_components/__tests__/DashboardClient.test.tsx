// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axeViolations } from "@/test/axe";
import DashboardClient from "../DashboardClient";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(cleanup);

const STATUSES = [
  "draft",
  "published",
  "ongoing",
  "completed",
  "cancelled",
] as const;

describe("DashboardClient", () => {
  it("dims completed and cancelled tournaments only", () => {
    render(
      <DashboardClient
        data={{
          organization: { id: "org-1", name: "Kelab Catur" },
          stats: {
            active_tournaments: 2,
            total_registrations: 0,
            total_revenue_cents: 0,
            pending_payout_cents: 0,
          },
          tournament_count: 5,
          recent_tournaments: STATUSES.map((status) => ({
            id: status,
            name: `The ${status} one`,
            start_date: "2027-01-10",
            current_participants: 0,
            max_participants: null,
            status,
          })),
        }}
      />,
    );
    const dimmed = STATUSES.filter((status) => {
      const { classList } = screen
        .getByText(`The ${status} one`)
        .closest("tr")!;
      expect(classList.contains("duration-100")).toBe(true);
      return classList.contains("opacity-60");
    });
    expect(dimmed).toEqual(["completed", "cancelled"]);
    expect(
      screen.getByRole("link", { name: "View all (5)" }).getAttribute("href"),
    ).toContain("/my/organizations/org-1/tournaments");
  });

  const DATA = {
    organization: { id: "org-1", name: "Kelab Catur", agreement_version: null },
    bank_account: null,
    stats: {
      active_tournaments: 2,
      total_registrations: 1200,
      total_revenue_cents: 412500,
      pending_payout_cents: 379500,
    },
    tournament_count: 0,
    recent_tournaments: [],
  };

  it("shows the four figures, and a button to create a tournament", async () => {
    const { container } = render(<DashboardClient data={DATA} />);
    for (const figure of ["2", "1,200", "MYR 4,125.00", "MYR 3,795.00"]) {
      expect(screen.getByText(figure)).toBeTruthy();
    }
    expect(
      screen
        .getByRole("link", { name: "Create Tournament" })
        .getAttribute("href"),
    ).toBe("/my/organizations/org-1/tournaments/create");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("links to the payouts only for someone who can read them", () => {
    render(<DashboardClient data={DATA} />);
    expect(screen.queryByRole("link", { name: "View payouts" })).toBeNull();
    cleanup();
    render(<DashboardClient data={DATA} canReadPayouts />);
    expect(screen.getByRole("link", { name: "View payouts" })).toBeTruthy();
  });

  it("puts every notice that applies above the figures", () => {
    render(
      <DashboardClient
        data={DATA}
        pendingNominations={[
          {
            tournament_id: "t-1",
            tournament_name: "Nominated Open",
            organizing_organization: "Another Club",
            start_date: "2027-02-01",
          },
        ]}
        winnersDue={[
          {
            tournament_id: "t-2",
            name: "Finished Open",
            end_date: "2026-12-20",
          },
        ]}
      />,
    );
    const figures = screen.getByText("Active Tournaments");
    for (const notice of [
      /Organizer Agreement/,
      "No payout bank account",
      "Payout nominations",
      "Winners to enter",
    ]) {
      const heading = screen.getByRole("heading", { name: notice });
      expect(
        heading.compareDocumentPosition(figures) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
