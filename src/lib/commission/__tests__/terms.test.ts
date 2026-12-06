import { describe, expect, it } from "vitest";
import { currentTerms, fixedTerms } from "../terms";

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
