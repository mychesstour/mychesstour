import { describe, expect, it } from "vitest";
import {
  fromEntryFees,
  fromValidUntilTimestamp,
  toEntryFees,
  toValidUntilTimestamp,
} from "../entryFees";
import type { FeeTier, FeesData } from "../../types";
import type { EntryFee, EntryFeeInput } from "@/lib/tournaments/entry-fees";

function tier(overrides: Partial<FeeTier> & Pick<FeeTier, "type">): FeeTier {
  return {
    amount: "",
    validUntil: "",
    titles: [],
    ratingFrom: "",
    ratingTo: "",
    ageFrom: "",
    ageTo: "",
    ...overrides,
  };
}

function feesData(overrides: Partial<FeesData> = {}): FeesData {
  return {
    standardFee: "",
    tiers: [],
    standardLate: null,
    preservedFees: [],
    ...overrides,
  };
}

function fee(overrides: Partial<EntryFeeInput>): EntryFeeInput {
  return {
    tier: "standard",
    amount_cents: 0,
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

function rows(...fees: EntryFeeInput[]): EntryFee[] {
  return fees.map((f, i) => ({ ...f, id: i + 1 }));
}

describe("toEntryFees", () => {
  it("writes the standard fee and each tier as its own row", () => {
    const fees = toEntryFees(
      feesData({
        standardFee: 50,
        tiers: [
          tier({ type: "titled_players", amount: 0, titles: ["GM", "IM"] }),
          tier({
            type: "rating_based",
            amount: 30,
            ratingFrom: 1200,
            ratingTo: 1600,
          }),
          tier({ type: "age_based", amount: 20, ageFrom: 5, ageTo: 11 }),
        ],
      }),
    );

    expect(fees).toEqual([
      fee({ amount_cents: 5000 }),
      fee({ tier: "titled_players", amount_cents: 0, titles: ["GM", "IM"] }),
      fee({
        tier: "rating_based",
        amount_cents: 3000,
        min_rating: 1200,
        max_rating: 1600,
      }),
      fee({ tier: "age_based", amount_cents: 2000, min_age: 5, max_age: 12 }),
    ]);
  });

  it("turns the early-bird price into the standard fee's discount", () => {
    const [standard, ...rest] = toEntryFees(
      feesData({
        standardFee: 50,
        tiers: [
          tier({ type: "early_bird", amount: 40, validUntil: "2026-02-19" }),
        ],
      }),
    );

    expect(rest).toEqual([]);
    expect(standard).toEqual(
      fee({
        amount_cents: 5000,
        early_bird_until: "2026-02-19T23:59:59+08:00",
        early_bird_discount_cents: 1000,
      }),
    );
  });

  it("ends the early bird at the deadline when its last day runs past it", () => {
    const data = feesData({
      standardFee: 50,
      tiers: [
        tier({ type: "early_bird", amount: 40, validUntil: "2026-02-19" }),
      ],
    });

    expect(
      toEntryFees(data, "Asia/Kuala_Lumpur", "2026-02-19T10:00:00.000Z")[0]
        .early_bird_until,
    ).toBe("2026-02-19T10:00:00.000Z");
    expect(
      toEntryFees(data, "Asia/Kuala_Lumpur", "2026-02-25T10:00:00.000Z")[0]
        .early_bird_until,
    ).toBe("2026-02-19T23:59:59+08:00");
  });

  it("leaves out a zero lower bound, which every rating and age meets", () => {
    const fees = toEntryFees(
      feesData({
        standardFee: 50,
        tiers: [
          tier({
            type: "rating_based",
            amount: 30,
            ratingFrom: 0,
            ratingTo: 1400,
          }),
          tier({ type: "age_based", amount: 20, ageFrom: 0, ageTo: 11 }),
        ],
      }),
    );

    expect(fees[1]).toMatchObject({ min_rating: null, max_rating: 1400 });
    expect(fees[2]).toMatchObject({ min_age: null, max_age: 12 });
  });

  it("writes nothing for a draft with no standard fee or tiers yet", () => {
    expect(toEntryFees(feesData())).toEqual([]);
  });
});

describe("fromEntryFees", () => {
  it("hydrates the standard fee, its early bird and the tiers", () => {
    const data = fromEntryFees(
      rows(
        fee({
          amount_cents: 5000,
          early_bird_until: "2026-02-19T23:59:59+08:00",
          early_bird_discount_cents: 1000,
        }),
        fee({ tier: "titled_players", amount_cents: 0, titles: ["GM"] }),
        fee({ tier: "age_based", amount_cents: 2000, min_age: 5, max_age: 12 }),
      ),
    );

    expect(data.standardFee).toBe(50);
    expect(data.tiers).toEqual([
      tier({
        type: "early_bird",
        amount: 40,
        validUntil: "2026-02-19",
        validUntilSource: "2026-02-19T23:59:59+08:00",
      }),
      expect.objectContaining({
        type: "titled_players",
        amount: 0,
        titles: ["GM"],
      }),
      expect.objectContaining({
        type: "age_based",
        amount: 20,
        ageFrom: 5,
        ageTo: 11,
      }),
    ]);
    expect(data.preservedFees).toEqual([]);
  });

  it("keeps fees it has no editor for, so a save doesn't drop them", () => {
    const second = fee({
      tier: "rating_based",
      amount_cents: 2500,
      min_rating: 1800,
    });
    const data = fromEntryFees(
      rows(
        fee({
          amount_cents: 5000,
          late_from: "2026-03-01T00:00:00+08:00",
          late_fee_cents: 1000,
        }),
        fee({ tier: "rating_based", amount_cents: 3000, max_rating: 1200 }),
        second,
      ),
    );

    expect(data.preservedFees).toEqual([second]);
    expect(data.standardLate).toEqual({
      late_from: "2026-03-01T00:00:00+08:00",
      late_fee_cents: 1000,
    });
  });

  it("returns an empty form for a tournament with no fees", () => {
    expect(fromEntryFees(null)).toEqual(feesData());
  });
});

describe("round trip", () => {
  it("writes back exactly the rows it read", () => {
    const stored = [
      fee({
        amount_cents: 5000,
        early_bird_until: "2026-02-19T20:00:00+08:00",
        early_bird_discount_cents: 1000,
        late_from: "2026-03-01T00:00:00+08:00",
        late_fee_cents: 500,
      }),
      fee({ tier: "titled_players", amount_cents: 0, titles: ["GM", "WGM"] }),
      fee({
        tier: "rating_based",
        amount_cents: 3000,
        max_rating: 1400,
        late_from: "2026-03-01T00:00:00+08:00",
        late_fee_cents: 500,
      }),
      fee({ tier: "age_based", amount_cents: 2000, max_age: 12 }),
      fee({
        tier: "oku",
        amount_cents: 1500,
        late_from: "2026-03-01T00:00:00+08:00",
        late_fee_cents: 500,
      }),
    ];

    expect(toEntryFees(fromEntryFees(rows(...stored)))).toEqual(stored);
  });

  it("normalises an early-bird date only when the organizer picks a new one", () => {
    const hydrated = fromEntryFees(
      rows(
        fee({
          amount_cents: 5000,
          early_bird_until: "2026-02-19T20:00:00+08:00",
          early_bird_discount_cents: 1000,
        }),
      ),
    );
    hydrated.tiers[0] = { ...hydrated.tiers[0], validUntil: "2026-02-20" };

    expect(toEntryFees(hydrated)[0].early_bird_until).toBe(
      "2026-02-20T23:59:59+08:00",
    );
  });
});

describe("valid_until", () => {
  it("anchors the picked date to the end of that day in the venue timezone", () => {
    const stamp = toValidUntilTimestamp("2026-02-19");
    expect(stamp).toBe("2026-02-19T23:59:59+08:00");
    expect(new Date(stamp).toISOString()).toBe("2026-02-19T15:59:59.000Z");
  });

  it("reduces a stored timestamp to its venue-local calendar date", () => {
    expect(fromValidUntilTimestamp("2026-02-19T23:59:59+08:00")).toBe(
      "2026-02-19",
    );
    expect(fromValidUntilTimestamp("2026-02-19T20:00:00Z")).toBe("2026-02-20");
  });

  it("returns an empty string for missing or unparseable values", () => {
    expect(fromValidUntilTimestamp(null)).toBe("");
    expect(fromValidUntilTimestamp("")).toBe("");
    expect(fromValidUntilTimestamp("not a date")).toBe("");
  });

  it("ends the early bird when the day ends at the venue", () => {
    expect(toValidUntilTimestamp("2026-02-19", "Asia/Bangkok")).toBe(
      "2026-02-19T23:59:59+07:00",
    );
    const [standard] = toEntryFees(
      feesData({
        standardFee: 50,
        tiers: [
          tier({ type: "early_bird", amount: 40, validUntil: "2026-02-19" }),
        ],
      }),
      "Asia/Bangkok",
    );
    expect(
      fromEntryFees(rows(standard), "Asia/Bangkok").tiers[0].validUntil,
    ).toBe("2026-02-19");
  });
});
