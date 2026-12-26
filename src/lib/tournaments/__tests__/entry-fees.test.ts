import { describe, expect, it } from "vitest";
import {
  entryFeesFromInput,
  entryFeeLabelAt,
  legacyEntryFees,
  legacyTierOfEntryFee,
  sameEntryFees,
  type EntryFeeInput,
} from "../entry-fees";

function fee(overrides: Partial<EntryFeeInput> = {}): EntryFeeInput {
  return {
    tier: "standard",
    amount_cents: 5000,
    titles: null,
    min_rating: null,
    max_rating: null,
    min_age: null,
    max_age: null,
    nationality: null,
    early_bird_until: null,
    early_bird_discount_cents: null,
    late_from: null,
    late_fee_cents: null,
    ...overrides,
  };
}

function problemOf(raw: unknown): string | null {
  const result = entryFeesFromInput(raw);
  return result.ok ? null : result.problem;
}

describe("entryFeesFromInput", () => {
  it("accepts a full set and fills missing fields with null", () => {
    const result = entryFeesFromInput([
      { tier: "standard", amount_cents: 5000 },
      { tier: "titled_players", amount_cents: 0, titles: ["GM", "GM", "IM"] },
      { tier: "oku", amount_cents: 2000 },
    ]);

    expect(result).toEqual({
      ok: true,
      fees: [
        fee(),
        fee({ tier: "titled_players", amount_cents: 0, titles: ["GM", "IM"] }),
        fee({ tier: "oku", amount_cents: 2000 }),
      ],
    });
  });

  it("refuses a paid fee under RM5", () => {
    expect(problemOf([{ tier: "standard", amount_cents: 499 }])).toBe("amount");
    expect(problemOf([{ tier: "standard", amount_cents: 0 }])).toBeNull();
  });

  it("allows one standard and one OKU fee, but several of the others", () => {
    expect(
      problemOf([
        { tier: "standard", amount_cents: 0 },
        { tier: "standard", amount_cents: 500 },
      ]),
    ).toBe("standardCount");
    expect(
      problemOf([
        { tier: "oku", amount_cents: 500 },
        { tier: "oku", amount_cents: 600 },
      ]),
    ).toBe("okuCount");
    expect(
      problemOf([
        { tier: "rating_based", amount_cents: 500, max_rating: 1200 },
        { tier: "rating_based", amount_cents: 600, min_rating: 2000 },
      ]),
    ).toBeNull();
  });

  it("ties each condition to its tier", () => {
    expect(problemOf([{ tier: "titled_players", amount_cents: 0 }])).toBe(
      "titles",
    );
    expect(
      problemOf([{ tier: "standard", amount_cents: 0, titles: ["GM"] }]),
    ).toBe("titles");
    expect(problemOf([{ tier: "rating_based", amount_cents: 0 }])).toBe(
      "rating",
    );
    expect(
      problemOf([
        {
          tier: "rating_based",
          amount_cents: 0,
          min_rating: 1600,
          max_rating: 1200,
        },
      ]),
    ).toBe("rating");
    expect(
      problemOf([
        { tier: "age_based", amount_cents: 0, min_age: 12, max_age: 12 },
      ]),
    ).toBe("age");
  });

  it("reads a nationality fee's country, and refuses one on another tier", () => {
    const result = entryFeesFromInput([
      { tier: "nationality", amount_cents: 3000, nationality: "my" },
    ]);
    expect(result).toEqual({
      ok: true,
      fees: [
        fee({ tier: "nationality", amount_cents: 3000, nationality: "MY" }),
      ],
    });
    for (const raw of [
      { tier: "nationality", amount_cents: 3000 },
      { tier: "nationality", amount_cents: 3000, nationality: "Narnia" },
      { tier: "oku", amount_cents: 3000, nationality: "MY" },
    ]) {
      expect(problemOf([raw])).toBe("nationality");
    }
  });

  it("treats a zero minimum age as none", () => {
    expect(
      problemOf([{ tier: "age_based", amount_cents: 0, min_age: 0 }]),
    ).toBe("age");
    const result = entryFeesFromInput([
      { tier: "age_based", amount_cents: 0, min_age: 0, max_age: 12 },
    ]);
    expect(result.ok && result.fees[0].min_age).toBeNull();
  });

  it("keeps an early-bird price at RM5 or more, and a free fee without periods", () => {
    const until = "2026-02-19T23:59:59+08:00";
    expect(
      problemOf([
        {
          tier: "standard",
          amount_cents: 1000,
          early_bird_until: until,
          early_bird_discount_cents: 600,
        },
      ]),
    ).toBe("earlyBird");
    expect(
      problemOf([
        { tier: "standard", amount_cents: 1000, early_bird_until: until },
      ]),
    ).toBe("earlyBird");
    expect(
      problemOf([
        {
          tier: "standard",
          amount_cents: 0,
          late_from: until,
          late_fee_cents: 500,
        },
      ]),
    ).toBe("lateFee");
    expect(
      problemOf([
        {
          tier: "standard",
          amount_cents: 1000,
          early_bird_until: "2026-03-01T00:00:00Z",
          early_bird_discount_cents: 500,
          late_from: "2026-02-01T00:00:00Z",
          late_fee_cents: 500,
        },
      ]),
    ).toBe("periods");
  });

  it("refuses anything that isn't an array of fees", () => {
    expect(problemOf({ standard: { amount_cents: 0 } })).toBe("notArray");
    expect(problemOf([{ tier: "early_bird", amount_cents: 0 }])).toBe("tier");
    expect(problemOf([{ tier: "standard", amount_cents: 12.5 }])).toBe(
      "amount",
    );
  });
});

describe("sameEntryFees", () => {
  it("compares instants rather than their spelling, in any order", () => {
    const a = [
      fee({
        early_bird_until: "2026-02-19T23:59:59+08:00",
        early_bird_discount_cents: 500,
      }),
      fee({ tier: "oku", amount_cents: 2000 }),
    ];
    const b = [
      fee({ tier: "oku", amount_cents: 2000 }),
      fee({
        early_bird_until: "2026-02-19T15:59:59+00:00",
        early_bird_discount_cents: 500,
      }),
    ];
    expect(sameEntryFees(a, b)).toBe(true);
    expect(sameEntryFees(a, [b[0]])).toBe(false);
    expect(sameEntryFees([fee()], [fee({ amount_cents: 6000 })])).toBe(false);
  });
});

describe("legacyEntryFees", () => {
  it("shows the standard fee's early bird as a tier and the age cap inclusively", () => {
    const legacy = legacyEntryFees([
      { ...fee({ tier: "age_based", amount_cents: 2000, max_age: 12 }), id: 2 },
      {
        ...fee({
          early_bird_until: "2026-02-19T23:59:59+08:00",
          early_bird_discount_cents: 1000,
        }),
        id: 1,
      },
      { ...fee({ tier: "oku", amount_cents: 1500 }), id: 3 },
    ]);

    expect(legacy).toEqual({
      standard: { entry_fee_id: 1, amount_cents: 5000 },
      additional: [
        {
          entry_fee_id: 1,
          type: "early_bird",
          amount_cents: 4000,
          valid_until: "2026-02-19T23:59:59+08:00",
        },
        { entry_fee_id: 2, type: "age_based", amount_cents: 2000, age_max: 11 },
        { entry_fee_id: 3, type: "oku", amount_cents: 1500, oku: true },
      ],
    });
  });
});

describe("entryFeeLabelAt", () => {
  const early = {
    ...fee({
      early_bird_until: "2026-02-19T23:59:59+08:00",
      early_bird_discount_cents: 1000,
    }),
    id: 1,
  };

  it("calls the standard fee early bird until its early bird ends", () => {
    expect(entryFeeLabelAt(early, new Date("2026-02-19T15:00:00Z"))).toBe(
      "early_bird",
    );
    expect(entryFeeLabelAt(early, new Date("2026-02-19T16:00:00Z"))).toBe(
      "standard",
    );
  });

  it("names any other fee by its tier", () => {
    const junior = { ...fee({ tier: "age_based", max_age: 12 }), id: 2 };
    expect(entryFeeLabelAt(junior, new Date("2026-01-01T00:00:00Z"))).toBe(
      "age_based",
    );
  });
});

describe("legacyTierOfEntryFee", () => {
  it("carries the fee row's id and conditions", () => {
    expect(
      legacyTierOfEntryFee({
        ...fee({ tier: "rating_based", amount_cents: 3000, max_rating: 1600 }),
        id: 4,
      }),
    ).toEqual({
      entry_fee_id: 4,
      type: "rating_based",
      amount_cents: 3000,
      rating_max: 1600,
    });
  });

  it("marks an OKU fee, which has no other condition", () => {
    expect(
      legacyTierOfEntryFee({
        ...fee({ tier: "oku", amount_cents: 1500 }),
        id: 3,
      }),
    ).toEqual({
      entry_fee_id: 3,
      type: "oku",
      amount_cents: 1500,
      oku: true,
    });
  });
});
