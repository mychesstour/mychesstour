import { describe, expect, it } from "vitest";
import { fideNameVerified, fideRatingOf, ratingColumnsOf } from "../rating";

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

describe("fideNameVerified", () => {
  it("matches the player's name against FIDE's record", () => {
    const fide_player = { name: "Carlsen, Magnus" };
    expect(
      fideNameVerified({
        first_name: "Magnus",
        last_name: "Carlsen",
        fide_rating_verified: true,
        fide_player,
      }),
    ).toBe(true);
    expect(
      fideNameVerified({
        first_name: "Alice",
        last_name: "Smith",
        fide_rating_verified: true,
        fide_player,
      }),
    ).toBe(false);
  });

  it("is null without a FIDE record", () => {
    expect(
      fideNameVerified({
        first_name: "Magnus",
        last_name: "Carlsen",
        fide_rating_verified: true,
      }),
    ).toBeNull();
    expect(fideNameVerified(null)).toBeNull();
  });
});

describe("ratingColumnsOf", () => {
  const fide = { standard: 2100, rapid: 2050, blitz: null };
  const fide_player = { name: "Tan, Wei Ming", title: "FM" as const };

  it("reads the month's FIDE ratings and title while the name matches FIDE's", () => {
    expect(
      ratingColumnsOf({
        first_name: "Wei Ming",
        last_name: "Tan",
        fide_rating_verified: true,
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

  it("hides FIDE ratings and title while the name doesn't match or has no FIDE record", () => {
    for (const record of [fide_player, null]) {
      expect(
        ratingColumnsOf({
          first_name: "Ali",
          last_name: "Bakar",
          fide_rating_verified: true,
          fide,
          fide_player: record,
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

  it("hides FIDE ratings and title while the ID isn't verified", () => {
    expect(
      ratingColumnsOf({
        first_name: "Wei Ming",
        last_name: "Tan",
        fide_rating_verified: false,
        fide,
        fide_player,
      }),
    ).toMatchObject({ title: null, fide_standard_rating: null });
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
      ratingColumnsOf({
        first_name: "Wei Ming",
        last_name: "Tan",
        fide_rating_verified: true,
        fide: null,
        fide_player: null,
        mcf: null,
      }),
    ).toEqual(empty);
    expect(ratingColumnsOf(null)).toEqual(empty);
  });
});
