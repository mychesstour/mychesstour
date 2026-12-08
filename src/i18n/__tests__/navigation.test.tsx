// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";

vi.unmock("@/i18n/navigation");

const { intlPush, intlReplace, nextPush, nextReplace } = vi.hoisted(() => ({
  intlPush: vi.fn(),
  intlReplace: vi.fn(),
  nextPush: vi.fn(),
  nextReplace: vi.fn(),
}));

vi.mock("next-intl/navigation", () => ({
  createNavigation: () => ({
    Link: ({
      href,
      locale,
      children,
    }: {
      href: string;
      locale?: string;
      children: React.ReactNode;
    }) => (
      <a data-kind="localized" href={`/${locale ?? "en"}${href}`}>
        {children}
      </a>
    ),
    useRouter: () => ({
      push: intlPush,
      replace: intlReplace,
      refresh: vi.fn(),
    }),
    usePathname: () => "/",
    getPathname: ({ href }: { href: string }) => href,
  }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a data-kind="plain" href={href}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nextPush, replace: nextReplace }),
}));

import { Link, useRouter } from "../navigation";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Link", () => {
  it("keeps a page link in the reader's language", () => {
    render(<Link href="/privacy">Privacy</Link>);
    const link = screen.getByRole("link", { name: "Privacy" });
    expect(link.dataset.kind).toBe("localized");
    expect(link.getAttribute("href")).toBe("/en/privacy");
  });

  it("can link to the other language", () => {
    render(
      <Link href="/privacy" locale="ms">
        Dasar Privasi
      </Link>,
    );
    expect(
      screen.getByRole("link", { name: "Dasar Privasi" }).getAttribute("href"),
    ).toBe("/ms/privacy");
  });

  it("links to the admin console without a language prefix", () => {
    render(<Link href="/admin/bank-accounts">Review</Link>);
    const link = screen.getByRole("link", { name: "Review" });
    expect(link.dataset.kind).toBe("plain");
    expect(link.getAttribute("href")).toBe("/admin/bank-accounts");
  });
});

describe("useRouter", () => {
  it("navigates to pages in the reader's language", () => {
    const { result } = renderHook(() => useRouter());
    result.current.push("/my");
    result.current.replace("/settings");
    expect(intlPush).toHaveBeenCalledWith("/my");
    expect(intlReplace).toHaveBeenCalledWith("/settings");
    expect(nextPush).not.toHaveBeenCalled();
  });

  it("navigates to the admin console without a language prefix", () => {
    const { result } = renderHook(() => useRouter());
    result.current.push("/admin/dashboard");
    result.current.replace("/admin/payouts");
    expect(nextPush).toHaveBeenCalledWith("/admin/dashboard");
    expect(nextReplace).toHaveBeenCalledWith("/admin/payouts");
    expect(intlPush).not.toHaveBeenCalled();
  });
});
