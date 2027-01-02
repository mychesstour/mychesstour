// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useSidebarStore } from "@/stores/sidebar-store";
import { axeViolations } from "@/test/axe";

const { mockPathname, viewport } = vi.hoisted(() => ({
  mockPathname: vi.fn(),
  viewport: { mobile: false },
}));

vi.mock("next/navigation", () => ({
  usePathname: mockPathname,
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/components/OrgSwitcher", () => ({
  default: () => <p>Account switcher</p>,
}));
vi.mock("@/components/ThemeToggle", () => ({
  ThemeToggle: () => <p>Theme switch</p>,
}));

import PlayerDashboardShell from "../PlayerDashboardShell";

const LINKS = {
  "My Tournaments": "/my",
  Profile: "/profile",
  Dependents: "/settings/dependents",
  Settings: "/settings",
  "Become an Organizer": "/organizations",
  "Back to the site": "/",
};

const renderAt = (pathname: string) => {
  mockPathname.mockReturnValue(pathname);
  return render(<PlayerDashboardShell>Page content</PlayerDashboardShell>);
};

const current = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

function expectEveryLink() {
  for (const [name, href] of Object.entries(LINKS)) {
    expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(href);
  }
}

beforeEach(() => {
  viewport.mobile = false;
  useSidebarStore.setState({ open: true });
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

describe("PlayerDashboardShell", () => {
  it("has every link and what the navbar offers, without the footer", async () => {
    const { container } = renderAt("/my");
    expectEveryLink();
    expect(screen.getByText("Page content")).toBeTruthy();
    expect(screen.getByText("Account switcher")).toBeTruthy();
    expect(screen.getByText("Theme switch")).toBeTruthy();
    expect(screen.getByRole("link", { name: "BM" })).toBeTruthy();
    expect(container.querySelector("[data-no-footer]")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has every link in a drawer on a phone", async () => {
    viewport.mobile = true;
    renderAt("/my");
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(
      screen.getByRole("dialog", { name: "Account sections" }),
    ).toBeTruthy();
    expectEveryLink();
    expect(current()).toEqual(["My Tournaments"]);
    const link = screen.getByRole("link", { name: "Settings" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    ["/my", ["My Tournaments"]],
    ["/profile", ["Profile"]],
    ["/settings", ["Settings"]],
    ["/settings/claim-profile", ["Settings"]],
    ["/settings/dependents", ["Dependents"]],
    ["/settings/dependentsx", ["Settings"]],
    ["/settingsx", []],
  ])("marks the section of %s", (pathname, labels) => {
    renderAt(pathname);
    expect(current()).toEqual(labels);
  });

  it("stays closed on the next page", () => {
    renderAt("/my");
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    cleanup();
    const { container } = renderAt("/profile");
    expect(
      container
        .querySelector("[data-slot=sidebar-container]")
        ?.hasAttribute("inert"),
    ).toBe(true);
  });
});
