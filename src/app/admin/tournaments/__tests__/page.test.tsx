// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "@/test/axe";

const { mockClaims, mockPermission, mockLoad } = vi.hoisted(() => ({
  mockClaims: vi.fn(),
  mockPermission: vi.fn(),
  mockLoad: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock("next/form", () => ({
  default: (props: React.ComponentProps<"form">) => <form {...props} />,
}));
vi.mock("@/services/supabase/permission", () => ({
  getAuthClaims: mockClaims,
  hasGlobalPermission: mockPermission,
}));
vi.mock("@/services/tournaments/admin-list", () => ({
  ADMIN_TOURNAMENTS_PAGE_SIZE: 20,
  loadAdminTournaments: mockLoad,
}));

import AdminTournamentsPage from "../page";

const TOURNAMENT = {
  id: "t-old",
  name: "Old Open",
  organization_name: "KL Chess Club",
  start_date: null,
  status: "draft",
  current_participants: 0,
  max_participants: null,
};

async function renderPage(
  params: Record<string, string | string[] | undefined> = {},
) {
  return render(
    await AdminTournamentsPage({ searchParams: Promise.resolve(params) }),
  );
}

const href = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

describe("AdminTournamentsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClaims.mockResolvedValue({ id: "admin-1" });
    mockPermission.mockResolvedValue(true);
    mockLoad.mockResolvedValue({
      kind: "ok",
      total: 45,
      tournaments: [TOURNAMENT],
    });
  });
  afterEach(cleanup);

  it("sends a signed-out visitor to login", async () => {
    mockClaims.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/auth/login");
  });

  it("sends away someone without the permission", async () => {
    mockPermission.mockResolvedValue(false);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT:/");
    expect(mockPermission).toHaveBeenCalledWith("platform.tournament.read");
    expect(mockLoad).not.toHaveBeenCalled();
  });

  it("links each tournament to its admin page", async () => {
    const { container } = await renderPage();
    expect(href("Old Open")).toBe("/admin/tournaments/t-old");
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.getByText("0, no limit")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("reads the filters from the URL", async () => {
    await renderPage({ q: "  rapid ", status: "cancelled", page: "2" });
    expect(mockLoad).toHaveBeenCalledWith({
      query: "rapid",
      status: "cancelled",
      page: 2,
    });
  });

  it("ignores filters it doesn't know", async () => {
    await renderPage({ q: ["a", "b"], status: "ongoing", page: "-1" });
    expect(mockLoad).toHaveBeenCalledWith({
      query: "a",
      status: null,
      page: 1,
    });
  });

  it("keeps the filters between pages", async () => {
    await renderPage({ q: "rapid", status: "draft", page: "2" });
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(href("Previous page")).toBe(
      "/admin/tournaments?q=rapid&status=draft",
    );
    expect(href("Next page")).toBe(
      "/admin/tournaments?q=rapid&status=draft&page=3",
    );
  });

  it("goes back to page 1 when the status or the search changes", async () => {
    const { container } = await renderPage({
      q: "rapid",
      status: "draft",
      page: "2",
    });
    expect(href("Published")).toBe(
      "/admin/tournaments?q=rapid&status=published",
    );
    const form = container.querySelector("form") as HTMLFormElement;
    expect([...new FormData(form)]).toEqual([
      ["status", "draft"],
      ["q", "rapid"],
    ]);
  });

  it("goes to page 1 from a page past the end", async () => {
    mockLoad.mockResolvedValue({ kind: "past_end" });
    await expect(renderPage({ q: "rapid", page: "9" })).rejects.toThrow(
      "NEXT_REDIRECT:/admin/tournaments?q=rapid",
    );
  });

  it("offers the whole list when nothing matches", async () => {
    mockLoad.mockResolvedValue({ kind: "ok", total: 0, tournaments: [] });
    await renderPage({ q: "nothing" });
    expect(href("Show all tournaments")).toBe("/admin/tournaments");
  });

  it("says when the list can't be loaded", async () => {
    mockLoad.mockResolvedValue({ kind: "error" });
    await renderPage();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load");
  });
});
