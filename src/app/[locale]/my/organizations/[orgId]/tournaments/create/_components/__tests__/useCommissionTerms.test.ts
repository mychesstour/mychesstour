import { describe, expect, it } from "vitest";
import { fixedTerms } from "@/lib/commission/terms";
import { useCommissionTerms } from "../useCommissionTerms";

describe("useCommissionTerms", () => {
  const describeTerms = useCommissionTerms();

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
