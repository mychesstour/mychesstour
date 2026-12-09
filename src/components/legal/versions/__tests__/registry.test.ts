import { describe, expect, it } from "vitest";
import { LOCALES } from "@/i18n/locales";
import { LEGAL_DOCUMENTS, legalHistory } from "@/lib/reference/legal";
import { LEGAL_VERSIONS, legalBody } from "..";

describe("archived legal versions", () => {
  it.each(LEGAL_DOCUMENTS)(
    "keeps the wording of every %s version in the history, in every language",
    (document) => {
      for (const { version } of legalHistory(document)) {
        const body = legalBody(document, version);
        expect(body, `${document} ${version}`).not.toBeNull();
        for (const locale of LOCALES) {
          expect(body?.[locale], `${document} ${version} ${locale}`).toBeTypeOf(
            "function",
          );
        }
      }
    },
  );

  it.each(LEGAL_DOCUMENTS)(
    "archives no %s version the history doesn't list",
    (document) => {
      const recorded = legalHistory(document).map((entry) => entry.version);
      expect(Object.keys(LEGAL_VERSIONS[document]).sort()).toEqual(
        [...recorded].sort(),
      );
    },
  );

  it("finds nothing for an unknown version or an object key", () => {
    expect(legalBody("terms", "2026-11-18")).toBeNull();
    expect(legalBody("terms", "constructor")).toBeNull();
  });
});
