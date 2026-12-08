// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mockUsePathname = vi.hoisted(() => vi.fn(() => "/tournaments/kl-open"));

vi.mock("@/i18n/navigation", () => ({
  Link: ({
    href,
    locale,
    children,
    ...rest
  }: {
    href: string;
    locale: string;
    children: React.ReactNode;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={`/${locale}${href}`} {...rest}>
      {children}
    </a>
  ),
  usePathname: () => mockUsePathname(),
  getPathname: ({ href, locale }: { href: string; locale: string }) =>
    `/${locale}${href}`,
}));

import { LanguageSwitcher } from "../LanguageSwitcher";

const assign = vi.fn();

beforeEach(() => {
  vi.stubGlobal("location", {
    ...window.location,
    origin: "https://staging.mychesstour.com",
    search: "",
    hash: "",
    assign,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("LanguageSwitcher", () => {
  it("marks the current language and links to the other one on the same page", () => {
    render(<LanguageSwitcher />);
    expect(screen.getByText("English").getAttribute("aria-current")).toBe(
      "true",
    );
    const malay = screen.getByRole("link", { name: "Bahasa Malaysia" });
    expect(malay.getAttribute("href")).toBe("/ms/tournaments/kl-open");
    expect(malay.getAttribute("lang")).toBe("ms");
    expect(malay.getAttribute("hreflang")).toBe("ms");
  });

  it("shows short names in the compact navbar version", () => {
    render(<LanguageSwitcher variant="compact" />);
    expect(screen.getByText("EN")).toBeTruthy();
    expect(screen.getByRole("link", { name: "BM" })).toBeTruthy();
  });

  it("is labelled for screen readers", () => {
    render(<LanguageSwitcher />);
    expect(screen.getByRole("navigation", { name: "Language" })).toBeTruthy();
  });

  it("follows the link normally when there is no query to keep", () => {
    render(<LanguageSwitcher />);
    fireEvent.click(screen.getByRole("link", { name: "Bahasa Malaysia" }));
    expect(assign).not.toHaveBeenCalled();
  });

  it("keeps the query and fragment when switching", () => {
    vi.stubGlobal("location", {
      ...window.location,
      origin: "https://staging.mychesstour.com",
      search: "?tab=winners",
      hash: "#prizes",
      assign,
    });
    render(<LanguageSwitcher />);
    fireEvent.click(screen.getByRole("link", { name: "Bahasa Malaysia" }));
    expect(assign).toHaveBeenCalledWith(
      "https://staging.mychesstour.com/ms/tournaments/kl-open?tab=winners#prizes",
    );
  });
});
