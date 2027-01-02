// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { AdminTournament } from "@/services/tournaments/admin-list";
import AdminDashboardClient from "../AdminDashboardClient";

vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/supabase/anon", () => ({ createAnonClient: vi.fn() }));

function tournament(
  id: string,
  name: string,
  status: AdminTournament["status"],
): AdminTournament {
  return {
    id,
    name,
    organization_name: "KL Chess Club",
    start_date: "2099-09-01",
    status,
    current_participants: 0,
    max_participants: 64,
  };
}

const DATA = {
  stats: {
    total_users: 0,
    organizations: { total: 0, pending: 0, approved: 0, rejected: 0 },
    tournaments: { total: 3, published: 1, draft: 1, cancelled: 1 },
    total_registrations: 0,
    platform_revenue_cents: 0,
  },
  stuck_refunds: 0,
  pending_organizations: [],
  recent_tournaments: [
    tournament("t-published", "Published Open", "published"),
    tournament("t-draft", "Draft Open", "draft"),
    tournament("t-cancelled", "Cancelled Open", "cancelled"),
  ],
};

afterEach(cleanup);

describe("AdminDashboardClient recent tournaments", () => {
  it.each([
    ["Published Open", "t-published"],
    ["Draft Open", "t-draft"],
    ["Cancelled Open", "t-cancelled"],
  ])("links %s to the admin tournament view", (name, id) => {
    render(<AdminDashboardClient data={DATA} />);
    const link = screen.getByText(name).closest("a");
    expect(link?.getAttribute("href")).toBe(`/admin/tournaments/${id}`);
  });
});

describe("AdminDashboardClient links", () => {
  it("leads to the full list of tournaments", () => {
    render(<AdminDashboardClient data={DATA} />);
    expect(
      screen
        .getByRole("link", { name: "View all tournaments" })
        .getAttribute("href"),
    ).toBe("/admin/tournaments");
  });

  it("opens a pending application", () => {
    render(
      <AdminDashboardClient
        data={{
          ...DATA,
          pending_organizations: [
            {
              id: "org-1",
              name: "New Chess Club",
              email: null,
              created_at: "2026-01-15T20:00:00Z",
            },
          ],
        }}
      />,
    );
    expect(
      screen
        .getByRole("link", { name: "New Chess Club" })
        .getAttribute("href"),
    ).toBe("/admin/applications/org-1");
    expect(screen.getByText("16 Jan 2026")).toBeTruthy();
  });
});

describe("AdminDashboardClient stuck refunds", () => {
  it("shows no alert when nothing is stuck", () => {
    render(<AdminDashboardClient data={DATA} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [1, "1 refund is stuck. A player is still owed money."],
    [3, "3 refunds are stuck. Players are still owed money."],
  ])("alerts with the count (%i) and links to the stuck refunds", (count, text) => {
    render(<AdminDashboardClient data={{ ...DATA, stuck_refunds: count }} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(text);
    expect(alert.getAttribute("href")).toBe("/admin/refunds");
  });

  it("says it couldn't check rather than showing nothing", () => {
    render(<AdminDashboardClient data={{ ...DATA, stuck_refunds: null }} />);
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't check for stuck refunds.",
    );
  });
});
