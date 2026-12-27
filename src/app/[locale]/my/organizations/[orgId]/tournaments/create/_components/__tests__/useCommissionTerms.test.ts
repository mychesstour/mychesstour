import { describe, expect, it } from "vitest";
import { fixedTerms } from "@/lib/commission/terms";
import { useCommissionTerms } from "../useCommissionTerms";

describe("useCommissionTerms", () => {
  const describeTerms = useCommissionTerms();

  it("says the rate is fixed at publish", () => {
    expect(
      describeTerms({ rate: 8, minCents: 0, fixed: false, next: null }),
    ).toEqual([
      "The rate is fixed when you publish. Tournaments already published keep theirs.",
    ]);
  });

  it("names a scheduled change and the date it applies from", () => {
    expect(
      describeTerms({
        rate: 8,
        minCents: 0,
        fixed: false,
        next: {
          rate: 10,
          minCents: 0,
          effectiveAt: "2027-03-01T00:00:00+08:00",
        },
      }),
    ).toEqual([
      "8% now. 10% for tournaments published from 1 Mar 2027.",
      "The rate is fixed when you publish. Tournaments already published keep theirs.",
    ]);
  });

  it("says a published tournament keeps the rate it was published at", () => {
    expect(describeTerms(fixedTerms("7.50", 0))).toEqual([
      "This tournament's rate was fixed at 7.5% when it was published.",
    ]);
  });

  it("names the minimum commission per paid entry", () => {
    expect(
      describeTerms({ rate: 7, minCents: 200, fixed: false, next: null }),
    ).toEqual([
      "A minimum of RM 2.00 applies to each paid entry.",
      "The rate is fixed when you publish. Tournaments already published keep theirs.",
    ]);
    expect(describeTerms(fixedTerms("5.00", 200))).toEqual([
      "This tournament's rate was fixed at 5% when it was published.",
      "A minimum of RM 2.00 applies to each paid entry.",
    ]);
  });

  it("names a scheduled change to the minimum", () => {
    expect(
      describeTerms({
        rate: 7,
        minCents: 200,
        fixed: false,
        next: {
          rate: 7,
          minCents: 300,
          effectiveAt: "2027-03-01T00:00:00+08:00",
        },
      })[0],
    ).toBe(
      "7% now. 7% (minimum RM 3.00) for tournaments published from 1 Mar 2027.",
    );
  });
});
