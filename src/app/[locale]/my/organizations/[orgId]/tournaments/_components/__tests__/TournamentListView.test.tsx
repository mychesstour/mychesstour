// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type {
  OrganizerListFilters,
  OrganizerTournamentPage,
} from "@/lib/tournaments/organizer-list";
import TournamentListView from "../TournamentListView";

afterEach(cleanup);

const RESULT: OrganizerTournamentPage = {
  organization: { id: "org-1", name: "KL Chess" },
  tournaments: [
    {
      id: "t-draft",
      name: "Undated Draft",
      start_date: null,
      current_participants: 0,
      max_participants: null,
      status: "draft",
    },
    {
      id: "t-done",
      name: "Finished Open",
      start_date: "2027-01-10",
      current_participants: 12,
      max_participants: 16,
      status: "completed",
    },
  ],
  total: 45,
  page: 2,
  pageCount: 3,
};

function renderList(
  result: OrganizerTournamentPage | null,
  filters: Partial<OrganizerListFilters> = {},
) {
  render(
    <TournamentListView
      orgId="org-1"
      filters={{ q: "", status: "", page: 1, ...filters }}
      result={result}
    />,
  );
}

const cells = (name: string) =>
  Array.from(
    screen.getByText(name).closest("tr")!.children,
    (cell) => cell.textContent,
  );
const href = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

describe("TournamentListView", () => {
  it("shows the same row as the dashboard", () => {
    renderList(RESULT);
    expect(cells("Undated Draft")).toEqual([
      "Undated Draft",
      "—",
      "0",
      "Draft",
      "Edit",
    ]);
    expect(cells("Finished Open")).toEqual([
      "Finished Open",
      "10 Jan 2027",
      "12 / 16",
      "Completed",
      "View",
    ]);
    expect(href("Edit Undated Draft")).toContain(
      "/my/organizations/org-1/tournaments/t-draft/edit",
    );
    expect(screen.getByText("45 tournaments")).toBeDefined();
  });

  it("keeps the filters when changing pages", () => {
    renderList(RESULT, { q: "open", status: "completed", page: 2 });
    expect(screen.getByText("Page 2 of 3")).toBeDefined();
    expect(href("Previous")).toContain("?q=open&status=completed");
    expect(href("Next")).toContain("?q=open&status=completed&page=3");
    expect(screen.getByLabelText("Tournament name")).toHaveProperty(
      "value",
      "open",
    );
    expect(screen.getByLabelText("Status")).toHaveProperty(
      "value",
      "completed",
    );
  });

  it("tells an empty list from filters that match nothing", () => {
    const none = {
      ...RESULT,
      tournaments: [],
      total: 0,
      page: 1,
      pageCount: 1,
    };
    renderList(none);
    expect(screen.getByText("No tournaments yet.")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Clear filters" })).toBeNull();
    cleanup();
    renderList(none, { status: "draft" });
    expect(
      screen.getByText("No tournaments match these filters."),
    ).toBeDefined();
    expect(href("Clear filters")).toMatch(/org-1\/tournaments$/);
  });

  it("says so when the list couldn't be loaded", () => {
    renderList(null);
    expect(screen.getByRole("alert").textContent).toBe(
      "Your tournaments couldn't be loaded. Try again.",
    );
  });
});
