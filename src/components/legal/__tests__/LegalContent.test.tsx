// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LOCALES } from "@/i18n/locales";
import LegalContent, { type LegalDocument } from "../LegalContent";

afterEach(cleanup);

const DOCUMENTS: LegalDocument[] = ["terms", "privacy", "organizerAgreement"];

function outline(document: LegalDocument, locale: (typeof LOCALES)[number]) {
  const { container } = render(
    <LegalContent document={document} locale={locale} variant="page" />,
  );
  const result = {
    sections: container.querySelectorAll("section").length,
    items: container.querySelectorAll("li").length,
    rows: container.querySelectorAll("tr").length,
    text: container.textContent ?? "",
  };
  cleanup();
  return result;
}

describe("LegalContent", () => {
  it.each(DOCUMENTS)(
    "%s has the same sections, list items and table rows in every language",
    (document) => {
      const [english, ...others] = LOCALES.map((locale) =>
        outline(document, locale),
      );
      for (const other of others) {
        expect(other.sections).toBe(english.sections);
        expect(other.items).toBe(english.items);
        expect(other.rows).toBe(english.rows);
      }
    },
  );

  it.each(DOCUMENTS)("%s says both language versions are equal", (document) => {
    expect(outline(document, "en").text).toMatch(
      /Both versions have equal legal effect/,
    );
    expect(outline(document, "ms").text).toMatch(
      /Kedua-dua versi mempunyai kesan undang-undang yang sama/,
    );
  });

  it("uses h2 section headings on a page and h3 inside a modal", () => {
    const { container, rerender } = render(
      <LegalContent document="terms" locale="ms" variant="page" />,
    );
    expect(container.querySelectorAll("h2").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("h3")).toHaveLength(0);

    rerender(<LegalContent document="terms" locale="ms" variant="modal" />);
    expect(container.querySelectorAll("h2")).toHaveLength(0);
    expect(container.querySelectorAll("h3").length).toBeGreaterThan(0);
  });

  it("opens the Organizer Agreement in a new tab only from a modal", () => {
    const { container, rerender } = render(
      <LegalContent document="terms" locale="en" variant="page" />,
    );
    const link = () =>
      container.querySelector('a[href="/organizer-agreement"]');
    expect(link()?.getAttribute("target")).toBeNull();

    rerender(<LegalContent document="terms" locale="en" variant="modal" />);
    expect(link()?.getAttribute("target")).toBe("_blank");
  });
});
