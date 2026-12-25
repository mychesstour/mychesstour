import { describe, expect, it } from "vitest";
import { validateFees } from "../feesValidation";
import type { FeeTier, FeesData } from "../../types";

function tier(overrides: Partial<FeeTier> & Pick<FeeTier, "type">): FeeTier {
  return {
    amount: "",
    validUntil: "",
    titles: [],
    ratingFrom: 0,
    ratingTo: "",
    ageFrom: 0,
    ageTo: "",
    ...overrides,
  };
}

function data(overrides: Partial<FeesData> = {}): FeesData {
  return {
    standardFee: 50,
    tiers: [],
    standardLate: null,
    preservedFees: [],
    ...overrides,
  };
}

describe("validateFees", () => {
  it("accepts a free standard fee and a paid one of RM5 or more", () => {
    expect(validateFees(data({ standardFee: 0 }))).toEqual({ tiers: {} });
    expect(validateFees(data({ standardFee: 5 }))).toEqual({ tiers: {} });
  });

  it("refuses a paid fee under RM5", () => {
    expect(validateFees(data({ standardFee: 4.99 })).standardFee).toBe(
      "minimumFee",
    );
    const errors = validateFees(
      data({
        tiers: [tier({ type: "rating_based", amount: 3, ratingTo: 1400 })],
      }),
    );
    expect(errors.tiers.rating_based?.amount).toBe("minimumFee");
  });

  it("keeps the early-bird price under the standard fee and at RM5 or more", () => {
    const earlyBird = (amount: number, standardFee: number) =>
      validateFees(
        data({
          standardFee,
          tiers: [
            tier({ type: "early_bird", amount, validUntil: "2099-01-01" }),
          ],
        }),
      ).tiers.early_bird?.amount;

    expect(earlyBird(40, 50)).toBeUndefined();
    expect(earlyBird(50, 50)).toBe("earlyBirdBelowStandard");
    expect(earlyBird(0, 50)).toBe("earlyBirdBelowStandard");
    expect(earlyBird(5, 0)).toBe("earlyBirdBelowStandard");
  });

  it("ends the early bird by the registration deadline", () => {
    const validUntil = (date: string) =>
      validateFees(
        data({
          tiers: [tier({ type: "early_bird", amount: 40, validUntil: date })],
        }),
        "2099-01-10",
      ).tiers.early_bird?.validUntil;

    expect(validUntil("2099-01-10")).toBeUndefined();
    expect(validUntil("2099-01-11")).toBe("earlyBirdAfterDeadline");
  });
});
