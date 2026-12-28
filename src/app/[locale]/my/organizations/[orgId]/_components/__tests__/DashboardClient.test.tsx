// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
});
