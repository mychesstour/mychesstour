import { describe, expect, it } from "vitest";
import { fideRatingOf, ratingColumnsOf } from "../rating";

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

describe("ratingColumnsOf", () => {
  const fide = { standard: 2100, rapid: 2050, blitz: null };
  const fide_player = { title: "FM" as const };

  it("reads the month's FIDE ratings and title once the name is verified", () => {
    expect(
      ratingColumnsOf({
        fide_name_verified: true,
        fide,
        fide_player,
        mcf: { rating: 1900 },
      }),
    ).toEqual({
      title: "FM",
      fide_standard_rating: 2100,
      fide_rapid_rating: 2050,
      fide_blitz_rating: null,
      national_rating: 1900,
    });
  });

  it("hides FIDE ratings and title while the name is unverified or unchecked", () => {
    for (const fide_name_verified of [false, null]) {
      expect(
        ratingColumnsOf({
          fide_name_verified,
          fide,
          fide_player,
          mcf: { rating: 1900 },
        }),
      ).toEqual({
        title: null,
        fide_standard_rating: null,
        fide_rapid_rating: null,
        fide_blitz_rating: null,
        national_rating: 1900,
      });
    }
  });

  it("is all null for an unrated player or no profile", () => {
    const empty = {
      title: null,
      fide_standard_rating: null,
      fide_rapid_rating: null,
      fide_blitz_rating: null,
      national_rating: null,
    };
    expect(
      ratingColumnsOf({ fide_name_verified: true, fide: null, mcf: null }),
    ).toEqual(empty);
    expect(ratingColumnsOf(null)).toEqual(empty);
  });
});
