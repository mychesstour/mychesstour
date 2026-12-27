import { describe, expect, it } from "vitest";
import {
  NO_FEES,
  blankTier,
  fromEntryFees,
  hoursBeforeDeadline,
  lateFrom,
  toEntryFees,
} from "../entryFees";
import type { FeeTier, FeesData } from "../../types";
import type { EntryFeeInput } from "@/lib/tournaments/entry-fees";
import { feeRow } from "@/test/entry-fees";

const DEADLINE = "2026-03-09T16:00:00.000Z";
const EARLY = "2026-02-19T18:30:00+08:00";
const LATE = "2026-03-07T16:00:00.000Z";
const SCHEDULE = { registrationDeadline: DEADLINE };

function tier(overrides: Partial<FeeTier> & Pick<FeeTier, "type">): FeeTier {
  return { ...blankTier(overrides.type), ...overrides };
}

function data(overrides: Partial<FeesData> = {}): FeesData {
  return { ...NO_FEES, ...overrides };
}

function fee(overrides: Partial<EntryFeeInput> = {}): EntryFeeInput {
  const { id: _id, ...input } = feeRow(overrides);
  return input;
}

const rows = (...fees: EntryFeeInput[]) =>
  fees.map((f, i) => ({ ...f, id: i + 1 }));

const early = (cents: number) => ({
  early_bird_until: EARLY,
  early_bird_discount_cents: cents,
});
const late = (cents: number) => ({ late_from: LATE, late_fee_cents: cents });

const PERIODS = {
  earlyBird: { discount: 20, until: "2026-02-19T18:30" },
  late: { fee: 10, hoursBefore: 48 },
} as const;

describe("toEntryFees", () => {
  it("writes the standard fee and each other fee with its one condition", () => {
    const fees = toEntryFees(
      data({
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
          tier({ type: "nationality", amount: 40, nationality: "MY" }),
          tier({ type: "oku", amount: 15 }),
        ],
      }),
    );

    expect(fees).toEqual([
      fee(),
      fee({ tier: "titled_players", amount_cents: 0, titles: ["GM", "IM"] }),
      fee({
        tier: "rating_based",
        amount_cents: 3000,
        min_rating: 1200,
        max_rating: 1600,
      }),
      fee({ tier: "age_based", amount_cents: 2000, min_age: 5, max_age: 12 }),
      fee({ tier: "nationality", amount_cents: 4000, nationality: "MY" }),
      fee({ tier: "oku", amount_cents: 1500 }),
    ]);
  });

  it("gives every paid fee the standard fee's early bird and late fee", () => {
    const fees = toEntryFees(
      data({
        standardFee: 100,
        ...PERIODS,
        tiers: [
          tier({ type: "nationality", amount: 80, nationality: "MY" }),
          tier({ type: "titled_players", amount: 0, titles: ["GM"] }),
        ],
      }),
      SCHEDULE,
    );

    expect(fees).toEqual([
      fee({ amount_cents: 10000, ...early(2000), ...late(1000) }),
      fee({
        tier: "nationality",
        amount_cents: 8000,
        nationality: "MY",
        ...early(2000),
        ...late(1000),
      }),
      fee({ tier: "titled_players", amount_cents: 0, titles: ["GM"] }),
    ]);
  });

  it("uses each fee's own amounts once they differ, on the same dates", () => {
    const [standard, oku, age] = toEntryFees(
      data({
        standardFee: 100,
        ...PERIODS,
        sameOffsets: false,
        tiers: [
          tier({ type: "oku", amount: 50, earlyBirdDiscount: 5, lateFee: 0 }),
          tier({ type: "age_based", amount: 60, ageTo: 11, lateFee: 25 }),
        ],
      }),
      SCHEDULE,
    );

    expect(standard).toEqual(
      fee({ amount_cents: 10000, ...early(2000), ...late(1000) }),
    );
    expect(oku).toEqual(
      fee({ tier: "oku", amount_cents: 5000, ...early(500) }),
    );
    expect(age).toEqual(
      fee({
        tier: "age_based",
        amount_cents: 6000,
        max_age: 12,
        ...late(2500),
      }),
    );
  });

  it("ends the early bird at the time set, in the venue's zone", () => {
    const until = (timeZone: string) =>
      toEntryFees(data({ standardFee: 50, earlyBird: PERIODS.earlyBird }), {
        ...SCHEDULE,
        timeZone,
      })[0].early_bird_until;
    expect(until("Asia/Kuala_Lumpur")).toBe(EARLY);
    expect(until("Asia/Bangkok")).toBe("2026-02-19T18:30:00+07:00");
  });

  it("starts the late fee at any time, and moves it with the deadline", () => {
    const hoursBefore = hoursBeforeDeadline(
      DEADLINE,
      "2026-03-07T21:07:00+08:00",
    );
    const from = (registrationDeadline: string) =>
      toEntryFees(data({ standardFee: 50, late: { fee: 10, hoursBefore } }), {
        registrationDeadline,
      })[0].late_from;
    expect(from(DEADLINE)).toBe("2026-03-07T13:07:00.000Z");
    expect(from("2026-03-10T16:00:00.000Z")).toBe("2026-03-08T13:07:00.000Z");
  });

  it("keeps a late price that has started when the deadline moves", () => {
    const stored = rows(fee({ amount_cents: 5000, ...late(1000) }));
    const moved = "2026-03-19T16:00:00.000Z";
    const from = (publishedAsOf: Date | null) =>
      toEntryFees(fromEntryFees(stored, undefined, DEADLINE, publishedAsOf), {
        registrationDeadline: moved,
      })[0].late_from;
    expect(from(new Date(LATE))).toBe(LATE);
    expect(from(new Date("2026-03-07T15:59:59.000Z"))).toBe(
      "2026-03-17T16:00:00.000Z",
    );
    expect(from(null)).toBe("2026-03-17T16:00:00.000Z");
  });

  it("leaves out a zero lower bound, which every rating and age meets", () => {
    const [, rating, age] = toEntryFees(
      data({
        standardFee: 50,
        tiers: [
          tier({ type: "rating_based", amount: 30, ratingTo: 1400 }),
          tier({ type: "age_based", amount: 20, ageTo: 11 }),
        ],
      }),
    );

    expect(rating).toMatchObject({ min_rating: null, max_rating: 1400 });
    expect(age).toMatchObject({ min_age: null, max_age: 12 });
  });

  it("writes nothing for a draft with no standard fee or tiers yet", () => {
    expect(toEntryFees(data())).toEqual([]);
  });
});

describe("fromEntryFees", () => {
  it("reads shared early-bird and late amounts as the same for every fee", () => {
    const form = fromEntryFees(
      rows(
        fee({ amount_cents: 10000, ...early(2000), ...late(1000) }),
        fee({
          tier: "nationality",
          amount_cents: 8000,
          nationality: "SG",
          ...early(2000),
          ...late(1000),
        }),
        fee({ tier: "titled_players", amount_cents: 0, titles: ["GM"] }),
      ),
      "Asia/Kuala_Lumpur",
      DEADLINE,
    );

    expect(form).toMatchObject({
      standardFee: 100,
      earlyBird: { discount: 20, until: "2026-02-19T18:30", source: EARLY },
      late: { fee: 10, hoursBefore: 48 },
      sameOffsets: true,
      preservedFees: [],
    });
    expect(form.tiers).toMatchObject([
      { type: "nationality", amount: 80, nationality: "SG" },
      { type: "titled_players", amount: 0, titles: ["GM"] },
    ]);
  });

  it("reads differing amounts as each fee's own", () => {
    const form = fromEntryFees(
      rows(
        fee({ amount_cents: 10000, ...early(2000) }),
        fee({ tier: "oku", amount_cents: 5000 }),
      ),
    );
    expect(form.sameOffsets).toBe(false);
    expect(form.tiers).toMatchObject([
      { type: "oku", earlyBirdDiscount: 0, lateFee: 0 },
    ]);
  });

  it("returns an empty form for a tournament with no fees", () => {
    expect(fromEntryFees(null)).toEqual(NO_FEES);
  });
});

describe("round trip", () => {
  it.each([
    ["shared", 2000, 1000],
    ["different", 500, 300],
  ])("writes back exactly the rows it read, with %s amounts", (_n, e, l) => {
    const stored = [
      fee({ amount_cents: 10000, ...early(2000), ...late(1000) }),
      fee({ tier: "titled_players", amount_cents: 0, titles: ["GM", "WGM"] }),
      fee({
        tier: "age_based",
        amount_cents: 6000,
        max_age: 12,
        ...early(e),
        ...late(l),
      }),
      fee({
        tier: "age_based",
        amount_cents: 7000,
        min_age: 12,
        max_age: 18,
        ...early(e),
        ...late(l),
      }),
      fee({ tier: "oku", amount_cents: 5000, ...early(e), ...late(l) }),
    ];
    const form = fromEntryFees(rows(...stored), "Asia/Kuala_Lumpur", DEADLINE);

    expect(form.preservedFees).toEqual([]);
    expect(toEntryFees(form, SCHEDULE)).toEqual(stored);
  });

  it("carries through a fee whose periods end on other dates", () => {
    const other = fee({
      tier: "oku",
      amount_cents: 5000,
      early_bird_until: "2026-02-10T23:59:59+08:00",
      early_bird_discount_cents: 500,
    });
    const stored = [fee({ amount_cents: 10000, ...early(2000) }), other];
    const form = fromEntryFees(rows(...stored));

    expect(form.preservedFees).toEqual([other]);
    expect(toEntryFees(form)).toEqual(stored);
  });

  it("keeps the stored early-bird instant until the organizer changes it", () => {
    const stored = "2026-02-19T23:59:59+08:00";
    const form = fromEntryFees(
      rows(fee({ early_bird_until: stored, early_bird_discount_cents: 1000 })),
    );
    expect(form.earlyBird!.until).toBe("2026-02-19T23:59");
    expect(toEntryFees(form)[0].early_bird_until).toBe(stored);
    form.earlyBird!.until = "2026-02-20T09:15";
    expect(toEntryFees(form)[0].early_bird_until).toBe(
      "2026-02-20T09:15:00+08:00",
    );
  });
});

describe("period instants", () => {
  it("counts the late fee back from the registration deadline", () => {
    expect(lateFrom(DEADLINE, 48)).toBe(LATE);
    expect(lateFrom("2026-03-09T20:00:00+08:00", 24)).toBe(
      "2026-03-08T12:00:00.000Z",
    );
    expect(lateFrom(null, 48)).toBeNull();
    expect(lateFrom(DEADLINE, null)).toBeNull();
    expect(hoursBeforeDeadline(DEADLINE, LATE)).toBe(48);
    expect(hoursBeforeDeadline(null, LATE)).toBeNull();
  });
});
