import { describe, expect, it } from "vitest";
import {
  ageCountingOf,
  earliestBirthDate,
  latestBirthDate,
  type AgeCutoff,
} from "@/lib/tournaments/age-cutoff";
import { addCalendarDays } from "@/lib/tournaments/datetime";
import { checkAgeEligibility } from "../utils";

const counting = (age_cutoff: AgeCutoff | null, start_date: string) =>
  ageCountingOf({ age_cutoff, start_date });

describe("a U12 event", () => {
  it.each([
    ["january_1", "2026-07-15", "2026-01-01", "2014-01-01"],
    ["birthday", "2026-07-15", "2026-07-15", "2014-07-16"],
    ["december_31", "2026-07-15", "2026-12-31", "2015-01-01"],
    ["january_1", "2027-01-01", "2027-01-01", "2015-01-01"],
    ["birthday", "2027-01-01", "2027-01-01", "2015-01-02"],
    ["birthday", "2026-12-31", "2026-12-31", "2015-01-01"],
  ] as const)(
    "on %s, starting %s, counts on %s and admits from %s",
    (cutoff, start, date, born) => {
      const on = counting(cutoff, start);
      expect(on.date).toBe(date);
      expect(earliestBirthDate(12, on)).toBe(born);
      expect(checkAgeEligibility(born, on, null, 12)).toBeNull();
      expect(checkAgeEligibility(addCalendarDays(born, -1), on, null, 12)).toBe(
        "too_old",
      );
    },
  );

  it("starting on 29 February", () => {
    const on = counting("birthday", "2028-02-29");
    expect(earliestBirthDate(11, on)).toBe("2017-03-01");
    expect(checkAgeEligibility("2017-03-01", on, null, 11)).toBeNull();
    expect(checkAgeEligibility("2017-02-28", on, null, 11)).toBe("too_old");
  });
});

describe("a minimum age", () => {
  it.each([
    ["january_1", "2026-07-15", "1976-01-01"],
    ["birthday", "2026-07-15", "1976-07-15"],
    ["december_31", "2026-07-15", "1976-12-31"],
    ["birthday", "2028-02-29", "1978-02-28"],
    ["birthday", "2026-02-28", "1976-02-28"],
  ] as const)("on %s, starting %s, admits up to %s", (cutoff, start, born) => {
    const on = counting(cutoff, start);
    expect(latestBirthDate(50, on)).toBe(born);
    expect(checkAgeEligibility(born, on, 50, null)).toBeNull();
    expect(checkAgeEligibility(addCalendarDays(born, 1), on, 50, null)).toBe(
      "too_young",
    );
  });

  it("still counts a birthday on the cutoff itself", () => {
    const on = counting("january_1", "2026-07-15");
    expect(checkAgeEligibility("1976-01-01", on, 50, null)).toBeNull();
    expect(checkAgeEligibility("1976-01-02", on, 50, null)).toBe("too_young");
  });
});

describe("without a cutoff", () => {
  it("counts on the start date", () => {
    expect(counting(null, "2026-07-15").date).toBe("2026-07-15");
  });
});
