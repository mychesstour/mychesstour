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

  it("puts the year in the Bahasa Malaysia copyright line", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain(
      `© ${new Date().getFullYear()} Abstrct Strat Ventures. Hak cipta terpelihara.`,
    );
  });

  it("names the owner and the full changelog in Bahasa Malaysia", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain("Dimiliki oleh Abstrct Strat Ventures");
    expect(html).toContain("Log perubahan penuh</a>");
  });

  it("marks Bahasa Malaysia as the current language", () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toMatch(/aria-current="true"[^>]*>Bahasa Malaysia</);
  });
});
