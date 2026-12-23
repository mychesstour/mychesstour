import { describe, expect, it } from "vitest";
import {
  AGE_CUTOFFS,
  ageCutoffDate,
  ageCutoffOf,
  earliestBirthDate,
} from "@/lib/tournaments/age-cutoff";
import { addCalendarDays } from "@/lib/tournaments/datetime";
import { checkAgeEligibility } from "../utils";

const START = "2026-07-15";

describe("a U12 event starting 15 July 2026", () => {
  it.each([
    ["january_1", "2026-01-01", "2014-01-01"],
    ["start_date", "2026-07-15", "2014-07-16"],
    ["december_31", "2026-12-31", "2015-01-01"],
  ] as const)("on %s counts on %s and admits from %s", (cutoff, date, born) => {
    expect(ageCutoffDate(START, cutoff)).toBe(date);
    expect(earliestBirthDate(12, date)).toBe(born);
    expect(checkAgeEligibility(born, date, null, 12)).toBeNull();
    expect(checkAgeEligibility(addCalendarDays(born, -1), date, null, 12)).toBe(
      "too_old",
    );
  });
});

describe("ageCutoffDate", () => {
  it("defaults to 1 January, and falls back to it without a start date", () => {
    expect(ageCutoffDate(START)).toBe("2026-01-01");
    expect(
      ageCutoffDate(null, "december_31", new Date("2027-03-01T00:00:00Z")),
    ).toBe("2027-01-01");
  });
});

describe("ageCutoffOf", () => {
  it.each(AGE_CUTOFFS)("reads %s back from its date", (cutoff) => {
    expect(ageCutoffOf(ageCutoffDate(START, cutoff), START)).toBe(cutoff);
  });

  it("recognises no choice in another year's date, or without dates", () => {
    expect(ageCutoffOf("2025-01-01", START)).toBeNull();
    expect(ageCutoffOf(null, START)).toBeNull();
    expect(ageCutoffOf("2026-01-01", null)).toBeNull();
  });
});

describe("earliestBirthDate", () => {
  it("handles a cutoff on 29 February", () => {
    expect(earliestBirthDate(11, "2028-02-29")).toBe("2017-03-01");
    expect(
      checkAgeEligibility("2017-03-01", "2028-02-29", null, 11),
    ).toBeNull();
    expect(checkAgeEligibility("2017-02-28", "2028-02-29", null, 11)).toBe(
      "too_old",
    );
  });
});

describe("a minimum age", () => {
  it("still counts a birthday on the cutoff itself", () => {
    expect(
      checkAgeEligibility("1976-01-01", "2026-01-01", 50, null),
    ).toBeNull();
    expect(checkAgeEligibility("1976-01-02", "2026-01-01", 50, null)).toBe(
      "too_young",
    );
  });
});
