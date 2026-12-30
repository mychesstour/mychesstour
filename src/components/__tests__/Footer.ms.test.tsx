import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { malayTranslator } from "@/test/intl";

vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: (namespace: string) => malayTranslator(namespace as never),
  useLocale: () => "ms",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

import Footer from "../Footer";

describe("Footer in Bahasa Malaysia", () => {
  it("names the legal pages in Bahasa Malaysia", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Terma dan Syarat");
    expect(html).toContain("Dasar Privasi");
    expect(html).toContain("Perjanjian Penganjur");
  });

  it("shows the copyright and SSM number in Bahasa Malaysia", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toMatch(
      /© [\d-]+ Abstrct Strat Ventures\. Hak cipta terpelihara\./,
    );
    expect(html).toContain("No. SSM: 202603137384");
  });

  it("names the full changelog in Bahasa Malaysia", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Log perubahan penuh</a>");
  });
});
