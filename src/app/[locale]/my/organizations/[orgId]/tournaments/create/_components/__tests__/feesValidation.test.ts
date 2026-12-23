import { describe, expect, it } from "vitest";
import { NO_FEES, blankTier } from "../entryFees";
import { validateFees } from "../feesValidation";
import type { FeeTier, FeesData } from "../../types";

const DATES = {
  registrationDeadline: "2099-01-09T12:00",
  startDate: "2099-01-10",
};

function tier(overrides: Partial<FeeTier> & Pick<FeeTier, "type">): FeeTier {
  return { ...blankTier(overrides.type), id: "t", ...overrides };
}

const check = (overrides: Partial<FeesData>, dates = DATES) =>
  validateFees({ ...NO_FEES, standardFee: 50, ...overrides }, dates);

const EARLY = { discount: 20, lastDay: "2099-01-01" };
const LATE = { fee: 10, hoursBefore: 48 };

describe("validateFees", () => {
  it("accepts a free standard fee and a paid one of RM5 or more", () => {
    expect(check({ standardFee: 0 })).toEqual({ tiers: {} });
    expect(check({ standardFee: 5 })).toEqual({ tiers: {} });
    expect(check({ standardFee: "" }).standardFee).toBe("standardRequired");
    expect(check({ standardFee: 4.99 }).standardFee).toBe("minimumFee");
  });

  it("accepts an early bird and a late fee together", () => {
    expect(check({ earlyBird: EARLY, late: LATE })).toEqual({ tiers: {} });
  });

  it("asks for the discount, and keeps the early-bird price at RM5 or more", () => {
    const discount = (value: number | "") =>
      check({ earlyBird: { ...EARLY, discount: value } }).discount;
    expect(discount("")).toBe("discountRequired");
    expect(discount(0)).toBe("discountRequired");
    expect(discount(45)).toBeUndefined();
    expect(discount(45.01)).toBe("earlyBirdTooLow");
  });

  it("ends the early bird by the deadline, and before the late fee starts", () => {
    const lastDay = (value: string, late: FeesData["late"] = null) =>
      check({ earlyBird: { ...EARLY, lastDay: value }, late }).lastDay;
    expect(lastDay("")).toBe("lastDayRequired");
    expect(lastDay("2099-01-09")).toBeUndefined();
    expect(lastDay("2099-01-10")).toBe("earlyBirdAfterDeadline");
    expect(lastDay("2099-01-07", LATE)).toBeUndefined();
    expect(lastDay("2099-01-08", LATE)).toBe("earlyBirdAfterLate");
  });

  it("needs the late fee, a start date, and a deadline after it starts", () => {
    expect(check({ late: { ...LATE, fee: "" } }).lateFee).toBe(
      "lateFeeRequired",
    );
    expect(check({ late: LATE }, { ...DATES, startDate: "" }).lateStart).toBe(
      "startDateFirst",
    );
    expect(
      check(
        { late: LATE },
        { ...DATES, registrationDeadline: "2099-01-05T23:59" },
      ).lateStart,
    ).toBe("lateAfterDeadline");
  });

  it("checks the shared discount against every paid fee", () => {
    const amount = (value: number) =>
      check({
        earlyBird: EARLY,
        tiers: [tier({ type: "oku", amount: value })],
      }).tiers.t?.amount;
    expect(amount(25)).toBeUndefined();
    expect(amount(24)).toBe("sharedDiscountTooHigh");
    expect(amount(0)).toBeUndefined();
  });

  it("checks a fee's own discount once they differ", () => {
    const own = (earlyBirdDiscount: number | "") =>
      check({
        earlyBird: EARLY,
        sameOffsets: false,
        tiers: [tier({ type: "oku", amount: 15, earlyBirdDiscount })],
      }).tiers.t?.earlyBirdDiscount;
    expect(own("")).toBeUndefined();
    expect(own(10)).toBeUndefined();
    expect(own(11)).toBe("earlyBirdTooLow");
    expect(own(-1)).toBe("negative");
  });

  it("asks each fee for its condition", () => {
    const errors = (value: FeeTier) => check({ tiers: [value] }).tiers.t;
    expect(errors(tier({ type: "titled_players", amount: 10 }))).toEqual({
      titles: "titlesRequired",
    });
    expect(errors(tier({ type: "nationality", amount: 10 }))).toEqual({
      nationality: "nationalityRequired",
    });
    expect(
      errors(
        tier({
          type: "rating_based",
          amount: 10,
          ratingFrom: 1800,
          ratingTo: 1400,
        }),
      ),
    ).toEqual({ rating: "ratingOrder" });
    expect(errors(tier({ type: "age_based", amount: 10 }))).toEqual({
      age: "ageToRequired",
    });
    expect(errors(tier({ type: "oku", amount: "" }))).toEqual({
      amount: "amountRequired",
    });
  });
});
