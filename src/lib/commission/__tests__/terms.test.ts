import { describe, expect, it } from "vitest";
import { currentTerms, describeTerms, fixedTerms } from "../terms";

describe("currentTerms", () => {
  it("is the rate in effect, with the scheduled change if there is one", () => {
    expect(
      currentTerms(
        { rate: 8 },
        { rate: 10, effective_at: "2027-03-01T00:00:00+08:00" },
      ),
    ).toEqual({
      rate: 8,
      fixed: false,
      next: { rate: 10, effectiveAt: "2027-03-01T00:00:00+08:00" },
    });
    expect(currentTerms({ rate: 8 }, null)).toEqual({
      rate: 8,
      fixed: false,
      next: null,
    });
  });

  it("is nothing when no rate is in effect", () => {
    expect(currentTerms(null, null)).toBeNull();
  });
});

describe("fixedTerms", () => {
  it("is a published tournament's own rate, which nothing changes", () => {
    expect(fixedTerms("7.50")).toEqual({ rate: 7.5, fixed: true, next: null });
  });
});

describe("describeTerms", () => {
  it("says the rate is fixed at publish", () => {
    expect(describeTerms({ rate: 8, fixed: false, next: null })).toEqual([
      "The rate is fixed when you publish. Tournaments already published keep theirs.",
    ]);
  });

  it("names a scheduled change and the date it applies from", () => {
    expect(
      describeTerms({
        rate: 8,
        fixed: false,
        next: { rate: 10, effectiveAt: "2027-03-01T00:00:00+08:00" },
      }),
    ).toEqual([
      "8% now. 10% for tournaments published from 1 Mar 2027.",
      "The rate is fixed when you publish. Tournaments already published keep theirs.",
    ]);
  });

  it("says a published tournament keeps the rate it was published at", () => {
    expect(describeTerms(fixedTerms("7.50"))).toEqual([
      "This tournament's rate was fixed at 7.5% when it was published.",
    ]);
  });
});
