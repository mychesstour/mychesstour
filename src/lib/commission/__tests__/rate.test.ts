import { describe, expect, it } from "vitest";
import {
  earliestIncreaseDate,
  effectiveInstant,
  formatRate,
  isCalendarDate,
  parseRate,
  todayInMalaysia,
  parseRinggitToCents,
} from "../rate";

describe("formatRate", () => {
  it("drops trailing zeros and keeps the decimals that were entered", () => {
    expect(formatRate(8)).toBe("8%");
    expect(formatRate("8.00")).toBe("8%");
    expect(formatRate("7.50")).toBe("7.5%");
    expect(formatRate(7.25)).toBe("7.25%");
    expect(formatRate(0)).toBe("0%");
  });
});

describe("parseRinggitToCents", () => {
  it("reads an RM amount with up to 2 decimal places as sen", () => {
    expect(parseRinggitToCents("2")).toBe(200);
    expect(parseRinggitToCents(" 2.50 ")).toBe(250);
    expect(parseRinggitToCents(0)).toBe(0);
    expect(parseRinggitToCents("0.07")).toBe(7);
  });

  it("refuses anything else", () => {
    for (const value of ["", "abc", "2.505", "-1", "1e3", null, undefined]) {
      expect(parseRinggitToCents(value)).toBeNull();
    }
  });
});

describe("parseRate", () => {
  it("accepts 0 to 99.99 with up to 2 decimal places", () => {
    expect(parseRate("8")).toBe(8);
    expect(parseRate(" 7.25 ")).toBe(7.25);
    expect(parseRate(7.5)).toBe(7.5);
    expect(parseRate("0")).toBe(0);
    expect(parseRate("99.99")).toBe(99.99);
  });

  it("refuses anything else", () => {
    for (const value of [
      "",
      "abc",
      "7.125",
      "-1",
      "100",
      "100.01",
      "101",
      "1e1",
      null,
      undefined,
      {},
    ]) {
      expect(parseRate(value)).toBeNull();
    }
  });
});

describe("isCalendarDate", () => {
  it("accepts real YYYY-MM-DD dates only", () => {
    expect(isCalendarDate("2027-03-01")).toBe(true);
    expect(isCalendarDate("2027-02-31")).toBe(false);
    expect(isCalendarDate("2027-3-1")).toBe(false);
    expect(isCalendarDate("2027-03-01T00:00")).toBe(false);
    expect(isCalendarDate(20270301)).toBe(false);
  });
});

describe("effectiveInstant", () => {
  it("is 00:00 Malaysia time on that date", () => {
    expect(effectiveInstant("2027-03-01")).toBe("2027-03-01T00:00:00+08:00");
    expect(new Date(effectiveInstant("2027-03-01")).toISOString()).toBe(
      "2027-02-28T16:00:00.000Z",
    );
  });
});

describe("todayInMalaysia", () => {
  it("is the calendar date in Malaysia, not UTC", () => {
    expect(todayInMalaysia(new Date("2026-12-07T17:00:00Z"))).toBe(
      "2026-12-08",
    );
    expect(todayInMalaysia(new Date("2026-12-07T15:59:00Z"))).toBe(
      "2026-12-07",
    );
  });
});

describe("earliestIncreaseDate", () => {
  it("is the first midnight at least 28 full days away", () => {
    expect(earliestIncreaseDate(new Date("2026-12-07T07:00:00Z"))).toBe(
      "2027-01-05",
    );
  });

  it("is exactly 28 days on when it is midnight in Malaysia now", () => {
    expect(earliestIncreaseDate(new Date("2026-12-06T16:00:00Z"))).toBe(
      "2027-01-04",
    );
  });

  it("never falls short of 28 days", () => {
    const now = new Date("2026-12-07T15:59:59Z");
    const earliest = new Date(
      effectiveInstant(earliestIncreaseDate(now)),
    ).getTime();
    expect(earliest - now.getTime()).toBeGreaterThanOrEqual(
      28 * 24 * 60 * 60 * 1000,
    );
  });
});
