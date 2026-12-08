import { describe, expect, it } from "vitest";
import { intlLocale, isLocale, LOCALE_NAMES, LOCALES } from "../locales";

describe("locales", () => {
  it("supports English and Bahasa Malaysia", () => {
    expect(LOCALES).toEqual(["en", "ms"]);
    expect(LOCALE_NAMES).toEqual({ en: "English", ms: "Bahasa Malaysia" });
  });

  it.each([
    ["en", true],
    ["ms", true],
    ["EN", false],
    ["ms-MY", false],
    ["", false],
    [undefined, false],
  ])("isLocale(%s) is %s", (value, expected) => {
    expect(isLocale(value)).toBe(expected);
  });

  it("formats numbers and dates the Malaysian way in each language", () => {
    expect(intlLocale("en")).toBe("en-MY");
    expect(intlLocale("ms")).toBe("ms-MY");
    const date = new Date("2026-12-08T04:00:00Z");
    const month = (locale: "en" | "ms") =>
      date.toLocaleDateString(intlLocale(locale), {
        month: "long",
        timeZone: "Asia/Kuala_Lumpur",
      });
    expect(month("en")).toBe("December");
    expect(month("ms")).toBe("Disember");
  });
});
