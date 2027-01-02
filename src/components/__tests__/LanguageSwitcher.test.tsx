// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const replace = vi.hoisted(() => vi.fn());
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
  useRouter: () => ({ replace }),
}));

import { LanguageSwitcher } from "../LanguageSwitcher";
import { useAuthStore } from "@/stores/auth-store";

const assign = vi.fn();
const fetchMock = vi.fn(() => Promise.resolve(new Response(null)));

beforeEach(() => {
  vi.stubGlobal("location", {
    ...window.location,
    origin: "https://staging.mychesstour.com",
    search: "",
    hash: "",
    assign,
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  useAuthStore.getState().reset();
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

  it("replaces the page in the history and stays where it was scrolled", () => {
    render(<LanguageSwitcher />);
    const followed = fireEvent.click(
      screen.getByRole("link", { name: "Bahasa Malaysia" }),
    );
    expect(followed).toBe(false);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/tournaments/kl-open", {
      locale: "ms",
      scroll: false,
    });
  });

  it.each(["ctrlKey", "metaKey", "shiftKey", "altKey"])(
    "leaves a click with %s to the browser",
    (key) => {
      render(<LanguageSwitcher />);
      const link = screen.getByRole("link", { name: "Bahasa Malaysia" });
      link.addEventListener("click", (event) => {
        expect(event.defaultPrevented).toBe(false);
      });
      fireEvent.click(link, { [key]: true });
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it("keeps the query and fragment without reloading", () => {
    vi.stubGlobal("location", {
      ...window.location,
      origin: "https://staging.mychesstour.com",
      search: "?tab=winners",
      hash: "#prizes",
      assign,
    });
    render(<LanguageSwitcher />);
    fireEvent.click(screen.getByRole("link", { name: "Bahasa Malaysia" }));
    expect(replace).toHaveBeenCalledWith(
      "/tournaments/kl-open?tab=winners#prizes",
      { locale: "ms", scroll: false },
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("saves the choice on a signed-in account", () => {
    useAuthStore.getState().setUser({
      id: "user-1",
      email: "siti@example.com",
      fullName: "Siti Aminah",
      initials: "SA",
    });
    render(<LanguageSwitcher />);
    fireEvent.click(screen.getByRole("link", { name: "Bahasa Malaysia" }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/me/locale",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ locale: "ms" }),
        keepalive: true,
      }),
    );
  });

  it("saves nothing for a signed-out visitor", () => {
    render(<LanguageSwitcher />);
    fireEvent.click(screen.getByRole("link", { name: "Bahasa Malaysia" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
