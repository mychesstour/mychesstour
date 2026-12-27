import { ageCountingOf } from "@/lib/tournaments/age-cutoff";
import { describe, expect, it } from "vitest";
import {
  checkParticipantAge,
  checkRestrictions,
  checkFeeTierEligibility,
  checkRatedRequirements,
  normalizeRestrictions,
} from "../validators";
import type { EligibilityProfile } from "../validators";
import { feeRow } from "@/test/entry-fees";
import type { RatingContext } from "@/app/[locale]/tournaments/utils";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CUTOFF = ageCountingOf({
  age_cutoff: "birthday",
  start_date: "2026-05-12",
});

// Which rating list a check reads. A FIDE-rated event is judged on the FIDE
// list for its format and an MCF-rated one on the national rating, with no
// substitution between them; an event rated by neither takes whichever the
// player has.
const FIDE = (formatType: string): RatingContext => ({
  formatType,
  isFideRated: true,
  isMcfRated: false,
});
const MCF = (formatType: string): RatingContext => ({
  formatType,
  isFideRated: false,
  isMcfRated: true,
});
const UNRATED_EVENT = (formatType: string): RatingContext => ({
  formatType,
  isFideRated: false,
  isMcfRated: false,
});

// On CUTOFF, DOB_18 yields age 18, DOB_17 yields age 17
const DOB_18 = "2008-05-12";
const DOB_17 = "2008-05-13";

function makeProfile(
  overrides: Partial<EligibilityProfile> = {},
): EligibilityProfile {
  return {
    date_of_birth: null,
    gender: "male",
    oku_verified: null,
    title: null,
    fide_standard_rating: null,
    fide_rapid_rating: null,
    fide_blitz_rating: null,
    national_rating: null,
    fide_id: null,
    national_rating_id: null,
    national_rating_verified: false,
    nationality: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// normalizeRestrictions
// ---------------------------------------------------------------------------

describe("normalizeRestrictions", () => {
  it("returns null for null input", () => {
    expect(normalizeRestrictions(null)).toBeNull();
  });

  it("returns null for undefined input", () => {
    expect(normalizeRestrictions(undefined)).toBeNull();
  });

  it("passes through a flat object unchanged", () => {
    const flat = { max_rating: 1800, max_age: 12 };
    expect(normalizeRestrictions(flat)).toEqual(flat);
  });

  it("returns null for an empty object", () => {
    expect(normalizeRestrictions({})).toBeNull();
  });

  it("returns null for an object whose fields are all null", () => {
    const empty = {
      max_rating: null,
      min_age: null,
      max_age: null,
      gender: null,
      nationality: null,
      titles: [],
    };
    expect(normalizeRestrictions(empty)).toBeNull();
  });

  it("converts array rating restriction to flat format", () => {
    const raw = [{ type: "rating", max: 1799 }];
    expect(normalizeRestrictions(raw)).toEqual({ max_rating: 1799 });
  });

  it("converts array age restriction to flat format", () => {
    const raw = [{ type: "age", max: 18 }];
    expect(normalizeRestrictions(raw)).toEqual({ max_age: 18 });
  });

  it("converts array gender restriction to flat format", () => {
    const raw = [{ type: "gender", value: "female" }];
    expect(normalizeRestrictions(raw)).toEqual({ gender: "female" });
  });

  it("merges multiple restriction types from an array", () => {
    const raw = [
      { type: "rating", max: 1799 },
      { type: "age", max: 20 },
    ];
    expect(normalizeRestrictions(raw)).toEqual({
      max_rating: 1799,
      max_age: 20,
    });
  });

  it("maps both ends of an age range and only the top of a rating", () => {
    const raw = [
      { type: "rating", min: 1000, max: 1799 },
      { type: "age", min: 16, max: 20 },
    ];
    expect(normalizeRestrictions(raw)).toEqual({
      max_rating: 1799,
      min_age: 16,
      max_age: 20,
    });
  });

  it("normalizes a nationality restriction", () => {
    const raw = [{ type: "nationality", value: "MY" }];
    expect(normalizeRestrictions(raw)).toEqual({ nationality: "MY" });
  });

  it("ignores unknown restriction types (e.g. state)", () => {
    const raw = [{ type: "state", value: "Selangor" }];
    expect(normalizeRestrictions(raw)).toBeNull();
  });

  it("returns null for an empty array", () => {
    expect(normalizeRestrictions([])).toBeNull();
  });

  it("handles combined seed-style restrictions", () => {
    const raw = [
      { type: "nationality", value: "MY" },
      { type: "age", max: 20 },
    ];
    expect(normalizeRestrictions(raw)).toEqual({
      nationality: "MY",
      max_age: 20,
    });
  });
});

// ---------------------------------------------------------------------------
// checkRestrictions
// ---------------------------------------------------------------------------

describe("checkRestrictions", () => {
  describe("nationality restriction", () => {
    it("returns null when the player's nationality code matches", () => {
      expect(
        checkRestrictions(
          { nationality: "MY" },
          makeProfile({ nationality: "MY" }),
          FIDE("rapid"),
          CUTOFF,
        ),
      ).toBeNull();
    });

    it("returns 422 ELIGIBILITY_ERROR when the nationality does not match", async () => {
      const result = checkRestrictions(
        { nationality: "MY" },
        makeProfile({ nationality: "SG" }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result?.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
      expect(json.error.message).toMatch(/Malaysia/);
    });

    it("returns 422 VALIDATION_ERROR when the player's nationality is missing", async () => {
      const result = checkRestrictions(
        { nationality: "MY" },
        makeProfile({ nationality: null }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result?.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("gender restriction", () => {
    it("returns 422 when tournament is female-only and player is male", async () => {
      const result = checkRestrictions(
        { gender: "female" },
        makeProfile({ gender: "male" }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
      expect(json.error.message).toContain("female");
    });

    it("returns null when tournament is female-only and player is female", () => {
      const result = checkRestrictions(
        { gender: "female" },
        makeProfile({ gender: "female" }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("returns 422 when profile is null and gender restriction is set", async () => {
      const result = checkRestrictions(
        { gender: "female" },
        null,
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
    });
  });

  describe("no active restrictions", () => {
    it("returns null when all restriction fields are null", () => {
      const result = checkRestrictions(
        { max_rating: null, min_age: null, max_age: null },
        makeProfile(),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("returns null for empty restrictions object", () => {
      expect(
        checkRestrictions({}, makeProfile(), FIDE("rapid"), CUTOFF),
      ).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Title
  // -------------------------------------------------------------------------

  describe("title restriction", () => {
    it("returns null when player has a matching title", () => {
      const result = checkRestrictions(
        { titles: ["GM", "IM"] },
        makeProfile({ title: "GM" }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("returns 422 when player has no title and tournament requires titles", async () => {
      const result = checkRestrictions(
        { titles: ["GM", "IM"] },
        makeProfile({ title: null }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).not.toBeNull();
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
    });

    it("returns 422 when player's title is not in the allowed list", async () => {
      const result = checkRestrictions(
        { titles: ["GM", "IM"] },
        makeProfile({ title: "FM" }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.message).toContain("GM, IM");
    });
  });

  // -------------------------------------------------------------------------
  // Rating
  // -------------------------------------------------------------------------

  describe("rating restriction", () => {
    it("returns null when player rating is within the max", () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: 1500,
          fide_blitz_rating: null,
        }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("returns 422 when player FIDE rating exceeds max_rating", async () => {
      const result = checkRestrictions(
        { max_rating: 1500 },
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: 1800,
          fide_blitz_rating: null,
        }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
      expect(json.error.message).toContain("1500");
    });

    it("returns null when player has no rating and only max_rating is set", () => {
      const result = checkRestrictions(
        { max_rating: 1500 },
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: null,
        }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("does not substitute national_rating on a FIDE-rated tournament", () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: 1900,
        }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("does not substitute another FIDE list for the format's own", () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: 1900,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
        }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("reads the national rating on an MCF-rated tournament", () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: 1500,
          fide_blitz_rating: null,
          national_rating: 1900,
        }),
        MCF("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
    });

    it("reads either rating when the tournament is rated by neither federation", () => {
      expect(
        checkRestrictions(
          { max_rating: 1800 },
          makeProfile({
            fide_standard_rating: null,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
            national_rating: 1900,
          }),
          UNRATED_EVENT("rapid"),
          CUTOFF,
        )!.status,
      ).toBe(422);

      expect(
        checkRestrictions(
          { max_rating: 1800 },
          makeProfile({
            fide_standard_rating: null,
            fide_rapid_rating: 1900,
            fide_blitz_rating: null,
            national_rating: null,
          }),
          UNRATED_EVENT("rapid"),
          CUTOFF,
        )!.status,
      ).toBe(422);
    });

    it("uses the blitz key for blitz format tournaments", () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: 2000,
          fide_rapid_rating: 2000,
          fide_blitz_rating: 1600,
        }),
        FIDE("blitz"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("uses the standard key for classical format tournaments", async () => {
      const result = checkRestrictions(
        { max_rating: 1800 },
        makeProfile({
          fide_standard_rating: 2000,
          fide_rapid_rating: 1600,
          fide_blitz_rating: null,
        }),
        FIDE("classical"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
    });
  });

  // -------------------------------------------------------------------------
  // Age
  // -------------------------------------------------------------------------

  describe("age restriction", () => {
    it("returns null when player age is within min/max range", () => {
      const result = checkRestrictions(
        { min_age: 16, max_age: 20 },
        makeProfile({ date_of_birth: DOB_18 }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result).toBeNull();
    });

    it("returns 422 when date_of_birth is missing and age restriction is set", async () => {
      const result = checkRestrictions(
        { min_age: 18 },
        makeProfile({ date_of_birth: null }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 422 when player is below min_age", async () => {
      const result = checkRestrictions(
        { min_age: 18 },
        makeProfile({ date_of_birth: DOB_17 }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
      expect(json.error.message).toContain("18");
    });

    it("returns 422 when player exceeds max_age", async () => {
      const result = checkRestrictions(
        { max_age: 17 },
        makeProfile({ date_of_birth: DOB_18 }),
        FIDE("rapid"),
        CUTOFF,
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("ELIGIBILITY_ERROR");
      expect(json.error.message).toContain("17");
    });

    it("counts min_age as inclusive and max_age as exclusive", () => {
      const check = (
        restrictions: { min_age?: number; max_age?: number },
        date_of_birth: string,
      ) =>
        checkRestrictions(
          restrictions,
          makeProfile({ date_of_birth }),
          FIDE("rapid"),
          CUTOFF,
        );
      expect(check({ min_age: 18 }, DOB_18)).toBeNull();
      expect(check({ max_age: 18 }, DOB_18)?.status).toBe(422);
      expect(check({ max_age: 18 }, DOB_17)).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// checkFeeTierEligibility
// ---------------------------------------------------------------------------

describe("checkFeeTierEligibility", () => {
  describe("no tier restrictions", () => {
    it("returns null for a standard tier with no restrictions", () => {
      const tier = feeRow();
      expect(
        checkFeeTierEligibility(tier, makeProfile(), CUTOFF, FIDE("classical")),
      ).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Title
  // -------------------------------------------------------------------------

  describe("title restriction", () => {
    it("returns 400 when tier requires titles and player has no title", async () => {
      const tier = feeRow({ titles: ["GM", "IM"] });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ title: null }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
    });

    it("returns 400 when tier requires titles and player has wrong title", async () => {
      const tier = feeRow({ titles: ["GM", "IM"] });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ title: "FM" }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
    });

    it("returns null when player has a title matching the tier", () => {
      const tier = feeRow({ titles: ["GM", "IM", "FM"] });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ title: "FM" }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Age
  // -------------------------------------------------------------------------

  describe("rating restriction", () => {
    it("returns null when the player's rating is inside the tier range", () => {
      const tier = feeRow({ min_rating: 1500, max_rating: 1800 });
      expect(
        checkFeeTierEligibility(
          tier,
          makeProfile({
            fide_standard_rating: 1700,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
          }),
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();
    });

    it("returns 400 when the player's rating is below the tier's min_rating", async () => {
      const tier = feeRow({ min_rating: 1800 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({
          fide_standard_rating: 1600,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
        }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
      expect(json.error.message).toContain("1800");
    });

    it("returns 400 when the player's rating exceeds the tier's max_rating", async () => {
      const tier = feeRow({ max_rating: 1799 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({
          fide_standard_rating: 2000,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
        }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
      expect(json.error.message).toContain("1799");
    });

    it("treats the tier bounds as inclusive", () => {
      expect(
        checkFeeTierEligibility(
          feeRow({ min_rating: 1500, max_rating: 1800 }),
          makeProfile({
            fide_standard_rating: 1500,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
          }),
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();

      expect(
        checkFeeTierEligibility(
          feeRow({ min_rating: 1500, max_rating: 1800 }),
          makeProfile({
            fide_standard_rating: 1800,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
          }),
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();
    });

    it("blocks an unrated player from a tier with a floor", async () => {
      const result = checkFeeTierEligibility(
        feeRow({ min_rating: 1500 }),
        makeProfile({
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: null,
        }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
      expect(json.error.message).toMatch(/no FIDE standard rating/);
    });

    it("admits an unrated player to a tier that only caps the rating", () => {
      expect(
        checkFeeTierEligibility(
          feeRow({ max_rating: 1500 }),
          makeProfile({
            fide_standard_rating: null,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
            national_rating: null,
          }),
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();
    });

    it("keeps a nationality fee for players of that country", async () => {
      const check = (nationality: string | null) =>
        checkFeeTierEligibility(
          feeRow({ tier: "nationality", nationality: "MY" }),
          makeProfile({ nationality }),
          CUTOFF,
          FIDE("classical"),
        );
      expect(check("MY")).toBeNull();
      expect(check("SG")!.status).toBe(400);
      expect((await check("SG")!.json()).error.message).toContain("Malaysia");
      expect(check(null)!.status).toBe(422);
    });

    it("keeps the OKU fee for players with a verified OKU card", async () => {
      const oku = feeRow({ tier: "oku" });
      const check = (oku_verified: boolean | null) =>
        checkFeeTierEligibility(
          oku,
          makeProfile({ oku_verified }),
          CUTOFF,
          FIDE("classical"),
        );
      expect(check(true)).toBeNull();
      for (const unverified of [false, null]) {
        const result = check(unverified);
        expect(result!.status).toBe(400);
        expect((await result!.json()).error.message).toContain("OKU");
      }
    });

    it("ignores the national rating on a FIDE-rated tournament", async () => {
      // Nationally 1600, but no FIDE standard rating → unrated here, so the
      // cap admits them and the floor doesn't.
      const profile = makeProfile({
        fide_standard_rating: null,
        fide_rapid_rating: null,
        fide_blitz_rating: null,
        national_rating: 1600,
      });

      expect(
        checkFeeTierEligibility(
          feeRow({ max_rating: 1500 }),
          profile,
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();

      const result = checkFeeTierEligibility(
        feeRow({ min_rating: 1500 }),
        profile,
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      expect((await result!.json()).error.message).toContain("FIDE standard");
    });

    it("judges an MCF-rated tournament on the national rating", async () => {
      const profile = makeProfile({
        fide_standard_rating: 1400,
        fide_rapid_rating: null,
        fide_blitz_rating: null,
        national_rating: 1600,
      });

      const result = checkFeeTierEligibility(
        feeRow({ max_rating: 1500 }),
        profile,
        CUTOFF,
        MCF("classical"),
      );
      expect(result!.status).toBe(400);
    });

    it("takes whichever rating exists when neither federation rates the event", () => {
      expect(
        checkFeeTierEligibility(
          feeRow({ min_rating: 1500 }),
          makeProfile({
            fide_standard_rating: null,
            fide_rapid_rating: null,
            fide_blitz_rating: null,
            national_rating: 1600,
          }),
          CUTOFF,
          UNRATED_EVENT("classical"),
        ),
      ).toBeNull();
    });

    it("judges a blitz tournament on the blitz rating, not the standard one", () => {
      const tier = feeRow({ max_rating: 1500 });
      const profile = makeProfile({
        fide_standard_rating: 2000,
        fide_rapid_rating: null,
        fide_blitz_rating: 1400,
      });

      expect(
        checkFeeTierEligibility(tier, profile, CUTOFF, FIDE("blitz")),
      ).toBeNull();
      expect(
        checkFeeTierEligibility(tier, profile, CUTOFF, FIDE("classical"))!
          .status,
      ).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Age
  // -------------------------------------------------------------------------

  describe("age restriction", () => {
    it("returns 422 when date_of_birth is missing for age-restricted tier", async () => {
      const tier = feeRow({ max_age: 18 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ date_of_birth: null }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(422);
      const json = await result!.json();
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("returns 400 when player is below the tier's min_age", async () => {
      const tier = feeRow({ min_age: 18 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ date_of_birth: DOB_17 }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
    });

    it("returns 400 when player exceeds the tier's max_age", async () => {
      const tier = feeRow({ max_age: 17 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ date_of_birth: DOB_18 }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result!.status).toBe(400);
      const json = await result!.json();
      expect(json.error.code).toBe("INVALID_FEE_TIER");
    });

    it("counts min_age as inclusive and max_age as exclusive", () => {
      expect(
        checkFeeTierEligibility(
          feeRow({ min_age: 18 }),
          makeProfile({ date_of_birth: DOB_18 }),
          CUTOFF,
          FIDE("classical"),
        ),
      ).toBeNull();

      expect(
        checkFeeTierEligibility(
          feeRow({ max_age: 18 }),
          makeProfile({ date_of_birth: DOB_18 }),
          CUTOFF,
          FIDE("classical"),
        )?.status,
      ).toBe(400);
    });

    it("returns null for an under-19 tier when player is 18 (within range)", () => {
      const tier = feeRow({ min_age: 0, max_age: 19 });
      const result = checkFeeTierEligibility(
        tier,
        makeProfile({ date_of_birth: DOB_18 }),
        CUTOFF,
        FIDE("classical"),
      );
      expect(result).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// checkRatedRequirements
// ---------------------------------------------------------------------------

describe("checkRatedRequirements", () => {
  const UNRATED = { is_fide_rated: false, is_national_rated: false };

  it("returns null when the tournament is unrated", () => {
    expect(checkRatedRequirements(UNRATED, makeProfile())).toBeNull();
  });

  it("returns 422 when a FIDE-rated tournament player has no FIDE ID", async () => {
    const result = checkRatedRequirements(
      { is_fide_rated: true, is_national_rated: false },
      makeProfile({ fide_id: null }),
    );
    expect(result?.status).toBe(422);
    const json = await result!.json();
    expect(json.error.message).toMatch(/FIDE ID/);
  });

  it("returns null when a FIDE-rated tournament player has a FIDE ID", () => {
    expect(
      checkRatedRequirements(
        { is_fide_rated: true, is_national_rated: false },
        makeProfile({ fide_id: 5834567 }),
      ),
    ).toBeNull();
  });

  it("returns 422 when an MCF-rated tournament player has no MCF ID", async () => {
    const result = checkRatedRequirements(
      { is_fide_rated: false, is_national_rated: true },
      makeProfile({ national_rating_id: null }),
    );
    expect(result?.status).toBe(422);
    const json = await result!.json();
    expect(json.error.message).toMatch(/MCF ID/);
  });

  it("returns null when an MCF-rated tournament player has an MCF ID", () => {
    expect(
      checkRatedRequirements(
        { is_fide_rated: false, is_national_rated: true },
        makeProfile({ national_rating_id: 12345 }),
      ),
    ).toBeNull();
  });

  it("accepts an unconfirmed MCF ID for an MCF-rated tournament", () => {
    expect(
      checkRatedRequirements(
        { is_fide_rated: false, is_national_rated: true },
        makeProfile({ national_rating_id: 12345 }),
      ),
    ).toBeNull();
  });

  it("flags the missing FIDE ID first when both ratings are required", async () => {
    const result = checkRatedRequirements(
      { is_fide_rated: true, is_national_rated: true },
      makeProfile({ fide_id: null, national_rating_id: null }),
    );
    const json = await result!.json();
    expect(json.error.message).toMatch(/FIDE ID/);
  });

  it("returns 422 for a missing profile on a rated tournament", () => {
    const result = checkRatedRequirements(
      { is_fide_rated: true, is_national_rated: false },
      null,
    );
    expect(result?.status).toBe(422);
  });
});

describe("checkParticipantAge", () => {
  const TODAY = "2026-05-12";

  it("refuses a participant with an account who is under 18 today", async () => {
    const res = checkParticipantAge(
      { has_account: true, date_of_birth: DOB_17 },
      TODAY,
    );
    expect(res?.status).toBe(422);
    const json = await res!.json();
    expect(json.error.code).toBe("UNDER_18");
    expect(json.error.message).toMatch(/parent or guardian/);
  });

  it("allows a participant with an account on their 18th birthday", () => {
    expect(
      checkParticipantAge({ has_account: true, date_of_birth: DOB_18 }, TODAY),
    ).toBeNull();
  });

  it("exempts a participant with no account (a dependent)", () => {
    expect(
      checkParticipantAge({ has_account: false, date_of_birth: DOB_17 }, TODAY),
    ).toBeNull();
  });

  it("allows a participant with no date of birth on file", () => {
    expect(
      checkParticipantAge({ has_account: true, date_of_birth: null }, TODAY),
    ).toBeNull();
  });
});

describe("naming the player when a guardian registers them (#714)", () => {
  const AINA = { name: "Aina" };

  async function messageOf(response: Response | null) {
    expect(response).not.toBeNull();
    return (await response!.json()).error.message as string;
  }

  it("judges the dependent's own profile and names them in an age refusal", async () => {
    const restrictions = { max_age: 18 };
    expect(
      checkRestrictions(
        restrictions,
        makeProfile({ date_of_birth: "2015-01-01" }),
        UNRATED_EVENT("rapid"),
        CUTOFF,
        AINA,
      ),
    ).toBeNull();
    expect(
      await messageOf(
        checkRestrictions(
          restrictions,
          makeProfile({ date_of_birth: "2000-01-01" }),
          UNRATED_EVENT("rapid"),
          CUTOFF,
          AINA,
        ),
      ),
    ).toBe("Aina must be under 18 years old on 12 May 2026 to enter");
  });

  it("names the dependent for a missing date of birth or nationality", async () => {
    expect(
      await messageOf(
        checkRestrictions(
          { min_age: 8 },
          makeProfile(),
          UNRATED_EVENT("rapid"),
          CUTOFF,
          AINA,
        ),
      ),
    ).toBe(
      "Aina's player profile is missing a date of birth required for this tournament",
    );
    expect(
      await messageOf(
        checkRestrictions(
          { nationality: "MYS" },
          makeProfile(),
          UNRATED_EVENT("rapid"),
          CUTOFF,
          AINA,
        ),
      ),
    ).toBe(
      "Aina's profile is missing a nationality required for this tournament",
    );
  });

  it("names the dependent in a fee tier refusal", async () => {
    expect(
      await messageOf(
        checkFeeTierEligibility(
          feeRow({ max_age: 12 }),
          makeProfile({ date_of_birth: DOB_17 }),
          CUTOFF,
          UNRATED_EVENT("rapid"),
          AINA,
        ),
      ),
    ).toBe("Aina must be under 12 years old on 12 May 2026 for this fee");
    expect(
      await messageOf(
        checkFeeTierEligibility(
          feeRow({ min_rating: 1500 }),
          makeProfile(),
          CUTOFF,
          FIDE("rapid"),
          AINA,
        ),
      ),
    ).toMatch(/and Aina's profile has no FIDE rapid rating$/);
  });

  it("names the dependent for a missing federation ID", async () => {
    expect(
      await messageOf(
        checkRatedRequirements(
          { is_fide_rated: false, is_national_rated: true },
          makeProfile(),
          AINA,
        ),
      ),
    ).toBe(
      "Aina's profile is missing an MCF ID required for this MCF-rated tournament",
    );
  });

  it("still speaks to the player when they register themselves", async () => {
    expect(
      await messageOf(
        checkRatedRequirements(
          { is_fide_rated: true, is_national_rated: false },
          makeProfile(),
        ),
      ),
    ).toBe(
      "Your profile is missing a FIDE ID required for this FIDE-rated tournament",
    );
  });
});

describe("an unconfirmed MCF ID and a maximum rating", () => {
  const profile = makeProfile({ national_rating_id: 12345 });
  const mcfRated = {
    formatType: "rapid",
    isFideRated: false,
    isMcfRated: true,
  };

  it("is refused by a tournament or fee whose limit can't be checked", async () => {
    const results = [
      checkRestrictions({ max_rating: 1800 }, profile, mcfRated, CUTOFF),
      checkFeeTierEligibility(
        feeRow({ max_rating: 1800 }),
        profile,
        CUTOFF,
        mcfRated,
      ),
    ];
    for (const result of results) {
      expect(result?.status).toBe(422);
      const { error } = await result!.json();
      expect(error.code).toBe("ELIGIBILITY_ERROR");
      expect(error.message).toContain("1800");
      expect(error.message).toContain("confirmed");
    }
  });

  it("doesn't matter when FIDE ratings decide or there is no limit", () => {
    expect(
      checkRestrictions(
        { max_rating: 1800 },
        profile,
        { ...mcfRated, isFideRated: true },
        CUTOFF,
      ),
    ).toBeNull();
    expect(
      checkFeeTierEligibility(feeRow({}), profile, CUTOFF, mcfRated),
    ).toBeNull();
  });
});
