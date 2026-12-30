import { describe, expect, it } from "vitest";
import {
  countryByCode,
  countryName,
  countryOptions,
  nationalityMatches,
  normalizeCountryCode,
} from "../countries";

describe("countryByCode", () => {
  it("returns undefined for null, undefined and an empty string", () => {
    expect(countryByCode(null)).toBeUndefined();
    expect(countryByCode(undefined)).toBeUndefined();
    expect(countryByCode("")).toBeUndefined();
  });

  it("returns the country for an alpha-2 code", () => {
    const result = countryByCode("MY");
    expect(result?.name).toBe("Malaysia");
    expect(result?.alpha3).toBe("MYS");
  });

  it("doesn't resolve a name, an alpha-3 code or lower case", () => {
    expect(countryByCode("Malaysia")).toBeUndefined();
    expect(countryByCode("MYS")).toBeUndefined();
    expect(countryByCode("my")).toBeUndefined();
  });
});

describe("countryName", () => {
  it("names the country in the given language", () => {
    expect(countryName("US", "en")).toBe("United States");
    expect(countryName("US", "ms")).toBe("Amerika Syarikat");
  });

  it("returns null for no code", () => {
    expect(countryName(null, "en")).toBeNull();
  });

  it("falls back to the stored value for an unknown code", () => {
    expect(countryName("XX", "ms")).toBe("XX");
  });
});

describe("countryOptions", () => {
  it("lists every assigned country once, sorted by its name in the language", () => {
    const en = countryOptions("en");
    const ms = countryOptions("ms");
    expect(ms.map((c) => c.alpha2).sort()).toEqual(
      en.map((c) => c.alpha2).sort(),
    );
    const position = (list: typeof en, code: string) =>
      list.findIndex((c) => c.alpha2 === code);
    expect(position(en, "US")).toBeGreaterThan(position(en, "MY"));
    expect(position(ms, "US")).toBeLessThan(position(ms, "MY"));
  });

  it("has a distinct name for each country, which the search relies on", () => {
    for (const locale of ["en", "ms"] as const) {
      const names = countryOptions(locale).map((c) => c.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe("normalizeCountryCode", () => {
  it("accepts a known code in any case, trimmed", () => {
    expect(normalizeCountryCode("MY")).toBe("MY");
    expect(normalizeCountryCode(" sg ")).toBe("SG");
  });

  it("refuses names, alpha-3 codes, unknown codes and non-strings", () => {
    expect(normalizeCountryCode("Malaysia")).toBeNull();
    expect(normalizeCountryCode("MYS")).toBeNull();
    expect(normalizeCountryCode("XX")).toBeNull();
    expect(normalizeCountryCode(42)).toBeNull();
    expect(normalizeCountryCode(null)).toBeNull();
  });
});

describe("nationalityMatches", () => {
  it("matches the same code", () => {
    expect(nationalityMatches("MY", "MY")).toBe(true);
  });

  it("doesn't match another code or a missing nationality", () => {
    expect(nationalityMatches("MY", "SG")).toBe(false);
    expect(nationalityMatches("MY", null)).toBe(false);
  });
});
