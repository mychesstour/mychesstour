import { describe, expect, it } from "vitest";
import { fideRatingOf } from "../rating";

describe("fideRatingOf", () => {
  it("groups the three columns", () => {
    expect(
      fideRatingOf({
        fide_standard_rating: 2100,
        fide_rapid_rating: null,
        fide_blitz_rating: 2050,
      }),
    ).toEqual({ standard: 2100, rapid: null, blitz: 2050 });
  });

  it("is null for an unrated player or no profile", () => {
    expect(
      fideRatingOf({
        fide_standard_rating: null,
        fide_rapid_rating: null,
        fide_blitz_rating: null,
      }),
    ).toBeNull();
    expect(fideRatingOf(null)).toBeNull();
  });
});
