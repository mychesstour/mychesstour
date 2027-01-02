// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSidebarStore } from "@/stores/sidebar-store";
import { axeViolations } from "@/test/axe";

const { mockPathname, viewport, hasOrgPermission } = vi.hoisted(() => ({
  mockPathname: vi.fn(),
  viewport: { mobile: false },
  hasOrgPermission: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: mockPathname,
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/services/supabase/permission", () => ({ hasOrgPermission }));
vi.mock("@/components/OrgSwitcher", () => ({
  default: () => <p>Account switcher</p>,
}));
vi.mock("@/components/ThemeToggle", () => ({
  ThemeToggle: () => <p>Theme switch</p>,
}));

import OrganizationLayout from "../../layout";

const BASE = "/my/organizations/org-1";

const LINKS = {
  Dashboard: BASE,
  Tournaments: `${BASE}/tournaments`,
  Payouts: `${BASE}/payouts`,
  Members: `${BASE}/members`,
  Settings: `${BASE}/settings`,
  "Back to the site": "/",
};

async function renderAt(path: string, denied: string[] = []) {
  mockPathname.mockReturnValue(`${BASE}${path}`);
  hasOrgPermission.mockImplementation(
    async (_org: string, key: string) => !denied.includes(key),
  );
  return render(
    await OrganizationLayout({
      children: "Page content",
      params: Promise.resolve({ orgId: "org-1" }),
    }),
  );
}

const menuLinks = () =>
  Object.keys(LINKS).filter((name) => screen.queryByRole("link", { name }));

const current = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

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

describe("organization pages' menu", () => {
  it("has every link and what the navbar offers", async () => {
    const { container } = await renderAt("");
    for (const [name, href] of Object.entries(LINKS)) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        href,
      );
    }
    expect(screen.getByText("Page content")).toBeTruthy();
    expect(screen.getByText("Account switcher")).toBeTruthy();
    expect(screen.getByText("Theme switch")).toBeTruthy();
    expect(screen.getByRole("link", { name: "BM" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("has every link in a drawer on a phone", async () => {
    viewport.mobile = true;
    await renderAt("/members");
    expect(menuLinks()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(
      screen.getByRole("dialog", { name: "Organization sections" }),
    ).toBeTruthy();
    expect(menuLinks()).toEqual(Object.keys(LINKS));
    expect(current()).toEqual(["Members"]);
  });

  it.each([
    ["payout.read", "Payouts"],
    ["org.update", "Settings"],
  ])("without %s, hides only %s", async (permission, hidden) => {
    await renderAt("", [permission]);
    expect(menuLinks()).toEqual(
      Object.keys(LINKS).filter((name) => name !== hidden),
    );
  });

  it.each([
    ["", "Dashboard"],
    ["/tournaments", "Tournaments"],
    ["/tournaments/create", "Tournaments"],
    ["/tournaments/t-1/edit", "Tournaments"],
    ["/payouts", "Payouts"],
    ["/settings", "Settings"],
  ])("marks the section of %s", async (path, label) => {
    await renderAt(path);
    expect(current()).toEqual([label]);
  });
});
