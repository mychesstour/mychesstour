import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MIN_PAID_FEE_CENTS,
  entryFeesFromInput,
  entryFeePeriod,
  entryFeePrice,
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

describe("MIN_PAID_FEE_CENTS", () => {
  it("matches min_paid_entry_cents() in the database", () => {
    const sql = fs.readFileSync(
      "supabase/migrations/0114_commission_rates_functions.sql",
      "utf-8",
    );
    const value = sql.match(
      /FUNCTION min_paid_entry_cents\(\)[\s\S]*?SELECT (\d+);/,
    )?.[1];
    expect(Number(value)).toBe(MIN_PAID_FEE_CENTS);
  });
});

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

describe("entryFeePrice", () => {
  const priced = {
    ...fee({
      amount_cents: 5000,
      early_bird_until: "2026-02-19T15:59:59Z",
      early_bird_discount_cents: 1000,
      late_from: "2026-03-01T00:00:00Z",
      late_fee_cents: 2000,
    }),
    id: 1,
  };

  it.each([
    ["2026-02-19T15:59:58Z", "early_bird", 4000],
    ["2026-02-19T15:59:59Z", "regular", 5000],
    ["2026-02-28T23:59:59Z", "regular", 5000],
    ["2026-03-01T00:00:00Z", "late", 7000],
  ])("at %s is %s, as start_checkout prices it", (at, period, amount) => {
    expect(entryFeePeriod(priced, new Date(at))).toBe(period);
    expect(entryFeePrice(priced, new Date(at))).toBe(amount);
  });

  it("is the amount when the fee has no periods", () => {
    expect(entryFeePrice({ ...fee(), id: 1 }, new Date())).toBe(5000);
  });
});
