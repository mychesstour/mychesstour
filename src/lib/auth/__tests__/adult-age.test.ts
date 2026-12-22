import { afterEach, describe, expect, it, vi } from "vitest";
import { isUnderAdultAge } from "../adult-age";

describe("isUnderAdultAge", () => {
  it("is under 18 the day before the 18th birthday and not on it", () => {
    expect(isUnderAdultAge("2008-11-25", "2026-11-24")).toBe(true);
    expect(isUnderAdultAge("2008-11-24", "2026-11-24")).toBe(false);
    expect(isUnderAdultAge("1990-01-01", "2026-11-24")).toBe(false);
  });

  it("treats a 29 February birthday as reaching 18 on 1 March in a common year", () => {
    expect(isUnderAdultAge("2008-02-29", "2026-02-28")).toBe(true);
    expect(isUnderAdultAge("2008-02-29", "2026-03-01")).toBe(false);
  });

  it("handles today being 29 February", () => {
    expect(isUnderAdultAge("2010-02-28", "2028-02-29")).toBe(false);
    expect(isUnderAdultAge("2010-03-01", "2028-02-29")).toBe(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults today to the UTC date, as the database's current_date does", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T20:00:00Z"));
    expect(isUnderAdultAge("2008-11-25")).toBe(true);
    vi.setSystemTime(new Date("2026-11-25T00:00:00Z"));
    expect(isUnderAdultAge("2008-11-25")).toBe(false);
  });
});
