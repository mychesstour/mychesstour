import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

vi.mock("@/app/auth/logout/_actions/logout", () => ({ logout: vi.fn() }));
vi.mock("../ThemeToggle", () => ({ ThemeToggle: () => null }));
vi.mock("../OrgSwitcher", () => ({ default: () => null }));

import NavBar from "../NavBar";

function logoClasses(src: string): string[] {
  const html = renderToStaticMarkup(<NavBar />);
  const img = (html.match(/<img[^>]*>/g) ?? []).find((tag) =>
    tag.includes(src),
  );
  if (!img) throw new Error(`no logo with src ${src}`);
  expect(img).toContain('alt="MY Chess Tour"');
  return (img.match(/class="([^"]*)"/)?.[1] ?? "").split(" ");
}

describe("NavBar logo", () => {
  it("shows the light-mode logo unless the theme is dark", () => {
    const classes = logoClasses("/mct-logo-horizontal-light.svg");
    expect(classes).toContain("dark:hidden");
    expect(classes).not.toContain("hidden");
  });

  it("shows the dark-mode logo only when the theme is dark", () => {
    const classes = logoClasses("/mct-logo-horizontal-dark.svg");
    expect(classes).toContain("hidden");
    expect(classes).toContain("dark:block");
  });
});
