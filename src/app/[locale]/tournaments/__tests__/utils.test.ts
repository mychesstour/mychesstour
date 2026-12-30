import { ageCountingOf } from "@/lib/tournaments/age-cutoff";
import { describe, expect, it } from "vitest";
import {
  formatRm,
  toTitleCase,
  calculateAge,
  checkAgeEligibility,
  checkRatingEligibility,
  describeRatingList,
  resolvePlayerRating,
  getTournamentDateState,
  getStartingFee,
  listFeeRows,
  paginate,
} from "../utils";
import { getTodayInTimeZone } from "@/lib/tournaments/datetime";
import { feeRow } from "@/test/entry-fees";

describe("getTournamentDateState", () => {
  it("buckets against the day it is given", () => {
    expect(
      getTournamentDateState("2026-08-10", "2026-08-12", "2026-08-09"),
    ).toBe("upcoming");
    expect(
      getTournamentDateState("2026-08-10", "2026-08-12", "2026-08-12"),
    ).toBe("ongoing");
    expect(
      getTournamentDateState("2026-08-10", "2026-08-12", "2026-08-13"),
    ).toBe("completed");
  });

  it("treats a draft with no dates yet as not started", () => {
    expect(getTournamentDateState(null, null, "2026-08-09")).toBe("upcoming");
    expect(getTournamentDateState("2026-08-01", null, "2026-08-09")).toBe(
      "upcoming",
    );
  });

  it("can differ between two venues at the same instant", () => {
    // 2026-08-09 17:00 UTC: already the 10th in Manila, still the 9th in Yangon,
    // so the same one-day event is ongoing at one venue and upcoming at the other.
    const instant = new Date("2026-08-09T17:00:00Z");
    expect(
      getTournamentDateState(
        "2026-08-10",
        "2026-08-10",
        getTodayInTimeZone("Asia/Manila", instant),
      ),
    ).toBe("ongoing");
    expect(
      getTournamentDateState(
        "2026-08-10",
        "2026-08-10",
        getTodayInTimeZone("Asia/Yangon", instant),
      ),
    ).toBe("upcoming");
  });
});

describe("formatRm", () => {
  it("returns 'Free' for 0 cents", () => {
    expect(formatRm(0)).toBe("Free");
  });

  it("formats whole RM amounts with two decimal places", () => {
    expect(formatRm(3000)).toBe("RM30.00");
    expect(formatRm(2400)).toBe("RM24.00");
    expect(formatRm(1800)).toBe("RM18.00");
  });

  it("formats RM1 from 100 cents", () => {
    expect(formatRm(100)).toBe("RM1.00");
  });

  it("does not truncate cents (#359)", () => {
    expect(formatRm(10)).toBe("RM0.10");
    expect(formatRm(5050)).toBe("RM50.50");
  });

  it("formats thousands with a thousands separator", () => {
    const result = formatRm(100000);
    expect(result).toMatch(/^RM1.000\.00$/);
  });
});

describe("toTitleCase", () => {
  it("capitalises a single lowercase word", () => {
    expect(toTitleCase("standard")).toBe("Standard");
  });

  it("replaces underscores with spaces and capitalises each word", () => {
    expect(toTitleCase("early_bird")).toBe("Early Bird");
  });

  it("handles multiple underscore-separated words", () => {
    expect(toTitleCase("women_only_fee")).toBe("Women Only Fee");
  });

  it("treats spaces as word separators", () => {
    expect(toTitleCase("age based")).toBe("Age Based");
  });

  it("handles mixed underscores and spaces", () => {
    expect(toTitleCase("age_based fee")).toBe("Age Based Fee");
  });

  it("leaves an already-capitalised word unchanged", () => {
    expect(toTitleCase("Standard")).toBe("Standard");
  });

  it("handles consecutive separators", () => {
    expect(toTitleCase("a__b")).toBe("A B");
  });
});

describe("calculateAge", () => {
  it("returns correct age well before birthday", () => {
    const dob = new Date("2000-12-31");
    const now = new Date("2026-01-01");
    expect(calculateAge(dob, now)).toBe(25);
  });

  it("returns correct age well after birthday", () => {
    const dob = new Date("2000-01-01");
    const now = new Date("2026-06-01");
    expect(calculateAge(dob, now)).toBe(26);
  });

  it("counts the birthday itself as having turned the new age", () => {
    const dob = new Date("2008-05-12");
    const now = new Date("2026-05-12");
    expect(calculateAge(dob, now)).toBe(18);
  });

  it("returns one year less the day before birthday", () => {
    const dob = new Date("2008-05-13");
    const now = new Date("2026-05-12");
    expect(calculateAge(dob, now)).toBe(17);
  });
});

describe("checkAgeEligibility", () => {
  const CUTOFF = ageCountingOf({
    age_cutoff: "january_1",
    start_date: "2026-07-15",
  });
  const birthday = (start_date: string) =>
    ageCountingOf({ age_cutoff: "birthday", start_date });

  it("admits a U12 player who is 11 on the cutoff, and refuses one who is 12", () => {
    expect(checkAgeEligibility("2014-02-01", CUTOFF, null, 12)).toBeNull();
    expect(checkAgeEligibility("2014-01-02", CUTOFF, null, 12)).toBeNull();
    expect(checkAgeEligibility("2014-01-01", CUTOFF, null, 12)).toBeNull();
    expect(checkAgeEligibility("2013-12-31", CUTOFF, null, 12)).toBe("too_old");
  });

  it("counts the minimum age as reached on the birthday", () => {
    expect(checkAgeEligibility("1976-01-01", CUTOFF, 50, null)).toBeNull();
    expect(checkAgeEligibility("1976-01-02", CUTOFF, 50, null)).toBe(
      "too_young",
    );
  });

  it("checks both ends of a band", () => {
    expect(checkAgeEligibility("2016-07-01", CUTOFF, 12, 15)).toBe("too_young");
    expect(checkAgeEligibility("2010-01-01", CUTOFF, 12, 15)).toBe("too_old");
    expect(checkAgeEligibility("2013-01-01", CUTOFF, 12, 15)).toBeNull();
  });

  it("gives a 29 February birthday its new age on 1 March", () => {
    expect(checkAgeEligibility("2008-02-29", birthday("2026-02-28"), 18, null)).toBe(
      "too_young",
    );
    expect(checkAgeEligibility("2008-02-29", birthday("2026-03-01"), 18, null)).toBeNull();
  });

  it("admits anyone when there are no bounds", () => {
    expect(checkAgeEligibility("2000-01-01", CUTOFF, null, null)).toBeNull();
  });
});

describe("resolvePlayerRating", () => {
  const fide = (formatType: string) => ({
    formatType,
    isFideRated: true,
    isNationalRated: false,
  });
  const national = (formatType: string) => ({
    formatType,
    isFideRated: false,
    isNationalRated: true,
  });
  const unratedEvent = (formatType: string) => ({
    formatType,
    isFideRated: false,
    isNationalRated: false,
  });

  const profile = {
    fide_standard_rating: 2000,
    fide_rapid_rating: 1900,
    fide_blitz_rating: 1800,
    national_rating: 1500,
  };

  it("uses the blitz list for a blitz tournament", () => {
    expect(resolvePlayerRating(profile, fide("blitz"))).toBe(1800);
  });

  it("uses the rapid list for a rapid tournament", () => {
    expect(resolvePlayerRating(profile, fide("rapid"))).toBe(1900);
  });

  it("uses the standard list for a classical tournament", () => {
    expect(resolvePlayerRating(profile, fide("classical"))).toBe(2000);
  });

  it("treats an unknown format as standard", () => {
    expect(resolvePlayerRating(profile, fide("swiss"))).toBe(2000);
  });

  it("does not substitute another FIDE list when the format's own is missing", () => {
    expect(
      resolvePlayerRating(
        {
          fide_standard_rating: 2000,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: 1500,
        },
        fide("blitz"),
      ),
    ).toBeNull();
  });

  it("does not substitute the national rating on a FIDE-rated tournament", () => {
    expect(
      resolvePlayerRating(
        {
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: 1500,
        },
        fide("classical"),
      ),
    ).toBeNull();
  });

  it("reads only the national rating on a national-rated tournament", () => {
    expect(resolvePlayerRating(profile, national("classical"))).toBe(1500);
    expect(
      resolvePlayerRating(
        {
          fide_standard_rating: 2000,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: null,
        },
        national("classical"),
      ),
    ).toBeNull();
  });

  it("takes whichever rating exists when neither federation rates the event", () => {
    expect(resolvePlayerRating(profile, unratedEvent("classical"))).toBe(2000);
    expect(
      resolvePlayerRating(
        {
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: 1500,
        },
        unratedEvent("classical"),
      ),
    ).toBe(1500);
  });

  it("returns null for a player with no ratings at all", () => {
    expect(
      resolvePlayerRating(
        {
          fide_standard_rating: null,
          fide_rapid_rating: null,
          fide_blitz_rating: null,
          national_rating: null,
        },
        fide("classical"),
      ),
    ).toBeNull();
  });

  it("returns null for a null profile", () => {
    expect(resolvePlayerRating(null, fide("classical"))).toBeNull();
  });
});

describe("describeRatingList", () => {
  it("names the FIDE list for a FIDE-rated tournament", () => {
    expect(
      describeRatingList({
        formatType: "classical",
        isFideRated: true,
        isNationalRated: false,
      }),
    ).toBe("FIDE standard");
    expect(
      describeRatingList({
        formatType: "blitz",
        isFideRated: true,
        isNationalRated: false,
      }),
    ).toBe("FIDE blitz");
  });

  it("names the national list for a national-rated tournament", () => {
    expect(
      describeRatingList({
        formatType: "rapid",
        isFideRated: false,
        isNationalRated: true,
      }),
    ).toBe("national");
  });

  it("names both when neither federation rates the event", () => {
    expect(
      describeRatingList({
        formatType: "rapid",
        isFideRated: false,
        isNationalRated: false,
      }),
    ).toBe("FIDE rapid or national");
  });
});

describe("checkRatingEligibility", () => {
  it("returns null when the rating is inside the range", () => {
    expect(checkRatingEligibility(1700, 1500, 1800)).toBeNull();
  });

  it("treats both bounds as inclusive", () => {
    expect(checkRatingEligibility(1500, 1500, 1800)).toBeNull();
    expect(checkRatingEligibility(1800, 1500, 1800)).toBeNull();
  });

  it("flags a rating below the floor", () => {
    expect(checkRatingEligibility(1499, 1500, null)).toBe("below_min");
  });

  it("flags a rating above the cap", () => {
    expect(checkRatingEligibility(1801, null, 1800)).toBe("above_max");
  });

  it("blocks an unrated player from a floor", () => {
    expect(checkRatingEligibility(null, 1500, null)).toBe("below_min");
  });

  it("admits an unrated player under a cap", () => {
    expect(checkRatingEligibility(null, null, 1800)).toBeNull();
  });

  it("returns null when no bounds are set", () => {
    expect(checkRatingEligibility(null, null, null)).toBeNull();
    expect(checkRatingEligibility(2400, null, null)).toBeNull();
  });
});

describe("fee schedule", () => {
  const NOW = new Date("2026-08-01T00:00:00Z");
  const PAST = "2026-07-15T16:00:00Z";
  const FUTURE = "2026-08-15T16:00:00Z";
  const standard = (early_bird_until: string) =>
    feeRow({
      amount_cents: 4000,
      early_bird_until,
      early_bird_discount_cents: 800,
    });
  const junior = feeRow({
    id: 2,
    tier: "age_based",
    amount_cents: 2400,
    max_age: 12,
  });

  describe("listFeeRows", () => {
    it("prices each fee as of now, cheapest first (#353)", () => {
      const late = feeRow({
        id: 3,
        tier: "oku",
        amount_cents: 3000,
        late_from: PAST,
        late_fee_cents: 500,
      });
      expect(
        listFeeRows([late, standard(FUTURE), junior], NOW).map((r) => [
          r.fee.id,
          r.amount_cents,
          r.period,
          r.restricted,
        ]),
      ).toEqual([
        [2, 2400, "regular", true],
        [1, 3200, "early_bird", false],
        [3, 3500, "late", true],
      ]);
    });

    it("keeps the organizer's order on a tie", () => {
      const rows = listFeeRows(
        [feeRow({ id: 3, tier: "oku" }), feeRow({ id: 2 })],
        NOW,
      );
      expect(rows.map((r) => r.fee.id)).toEqual([2, 3]);
    });

    it("is empty without fees", () => {
      expect(listFeeRows(null, NOW)).toEqual([]);
    });
  });

  describe("getStartingFee", () => {
    it("starts from what anyone can pay now, not a restricted fee (#258)", () => {
      const fee = getStartingFee([standard(PAST), junior], NOW);
      expect(fee.amount_cents).toBe(4000);
      expect(fee.row?.fee.tier).toBe("standard");
      expect(fee.cheaperRestricted?.fee.tier).toBe("age_based");
    });

    it("starts from the early-bird price while it lasts", () => {
      const fee = getStartingFee([standard(FUTURE)], NOW);
      expect(fee.amount_cents).toBe(3200);
      expect(fee.row?.period).toBe("early_bird");
      expect(fee.cheaperRestricted).toBeNull();
    });

    it("ignores a restricted fee that isn't cheaper", () => {
      const fee = getStartingFee(
        [
          feeRow({ amount_cents: 3000 }),
          feeRow({ id: 2, tier: "titled_players", titles: ["GM"] }),
        ],
        NOW,
      );
      expect(fee.cheaperRestricted).toBeNull();
    });

    it("is free when the standard fee is free", () => {
      expect(
        getStartingFee([feeRow({ amount_cents: 0 })], NOW).amount_cents,
      ).toBe(0);
    });

    it("is 0 with no row when there are no fees", () => {
      expect(getStartingFee(null, NOW)).toEqual({
        amount_cents: 0,
        row: null,
        cheaperRestricted: null,
      });
    });
  });
});

describe("paginate", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);

  it("returns the requested page and the page count", () => {
    expect(paginate(items, 2, 10)).toEqual({
      items: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
      page: 2,
      pageCount: 3,
    });
  });

  it("returns a short last page", () => {
    expect(paginate(items, 3, 10)).toEqual({
      items: [21, 22, 23, 24, 25],
      page: 3,
      pageCount: 3,
    });
  });

  it("clamps a page past either end", () => {
    expect(paginate(items, 9, 10).page).toBe(3);
    expect(paginate(items, 0, 10).page).toBe(1);
    expect(paginate(items, -4, 10).page).toBe(1);
  });

  it("treats a non-numeric page as the first", () => {
    expect(paginate(items, Number.NaN, 10).page).toBe(1);
  });

  it("has one empty page for an empty list", () => {
    expect(paginate([], 1, 10)).toEqual({ items: [], page: 1, pageCount: 1 });
  });
});

describe("formatRm in Bahasa Malaysia", () => {
  it("reads a zero fee as Percuma", () => {
    expect(formatRm(0, "ms")).toBe("Percuma");
  });

  it("formats ringgit the same way in both languages", () => {
    expect(formatRm(123450, "ms")).toBe(formatRm(123450, "en"));
  });
});
