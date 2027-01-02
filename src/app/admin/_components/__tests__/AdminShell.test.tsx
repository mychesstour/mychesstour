// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "@/test/axe";
import { discoverRouteTemplates } from "@/test/appRoutes";

const { mockPathname, viewport } = vi.hoisted(() => ({
  mockPathname: vi.fn(),
  viewport: { mobile: false },
}));

vi.mock("next/navigation", () => ({ usePathname: mockPathname }));
vi.mock("@/components/OrgSwitcher", () => ({ default: () => null }));
vi.mock("@/components/ThemeToggle", () => ({ ThemeToggle: () => null }));

import AdminShell from "../AdminShell";
import { ADMIN_NAV } from "../admin-nav";
import { useSidebarStore } from "@/stores/sidebar-store";

const renderShell = () =>
  render(
    <AdminShell>
      <p>Page content</p>
    </AdminShell>,
  );

const current = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

describe("AdminShell", () => {
  beforeEach(() => {
    viewport.mobile = false;
    useSidebarStore.setState({ open: true });
    mockPathname.mockReturnValue("/admin/dashboard");
    vi.stubGlobal("matchMedia", () => ({
      matches: viewport.mobile,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("links to every admin section", () => {
    const sections = discoverRouteTemplates().filter(
      (route) => route.startsWith("/admin/") && !route.includes("["),
    );
    const linked = ADMIN_NAV.flatMap((group) =>
      group.links.map((link) => link.href),
    );
    expect(linked.sort()).toEqual(sections.sort());
  });

  it("shows the page beside the menu", async () => {
    const { container } = renderShell();
    expect(screen.getByText("Page content")).toBeTruthy();
    expect(current()).toEqual(["Dashboard"]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("marks the section of a page inside it", () => {
    mockPathname.mockReturnValue("/admin/tournaments/t-1");
    renderShell();
    expect(current()).toEqual(["Tournaments"]);
  });

  it("takes a hidden menu out of the tab order", () => {
    const { container } = renderShell();
    const menu = container.querySelector("[data-slot=sidebar-container]");
    expect(menu?.hasAttribute("inert")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(menu?.hasAttribute("inert")).toBe(true);
  });

  it("opens as a drawer on a phone, and closes when a link is followed", async () => {
    viewport.mobile = true;
    renderShell();
    expect(screen.queryByRole("link", { name: "Payouts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(screen.getByRole("dialog", { name: "Admin" })).toBeTruthy();
    const link = screen.getByRole("link", { name: "Payouts" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
