import { describe, expect, it } from "vitest";
import { hasPrizesErrors, validatePrizes } from "../prizesValidation";
import type { PrizesData } from "../../types";

const open = (prizes: PrizesData["categories"][number]["prizes"]) => ({
  id: "open",
  name: "Open",
  prizes,
});

describe("validatePrizes", () => {
  it("accepts placed prizes with cash or items, and special prizes beside them", () => {
    const errors = validatePrizes({
      categories: [
        open([
          { id: "a", placement: 1, amount: 300 },
          { id: "b", placement: 2, amount: "", items: ["medal"] },
        ]),
      ],
      specialPrizes: [{ id: "s", name: "Best Junior", amount: 50 }],
    });
    expect(hasPrizesErrors(errors)).toBe(false);
  });

  it("flags each placement and amount problem on its row", () => {
    const errors = validatePrizes({
      categories: [
        open([
          { id: "a", placement: "", amount: 100 },
          { id: "b", placement: 0, amount: 100 },
          { id: "c", placement: 2, amount: "" },
          { id: "d", placement: 2, amount: 0 },
        ]),
      ],
      specialPrizes: [],
    });
    expect(errors.categories.open.prizes).toEqual({
      a: { placement: "placementRequired" },
      b: { placement: "placementInvalid" },
      c: { amount: "amountRequired" },
      d: { placement: "placementDuplicate", amount: "amountPositive" },
    });
  });

  it("refuses a category with no prizes", () => {
    const errors = validatePrizes({
      categories: [
        open([]),
        {
          id: "u12",
          name: "U12",
          prizes: [{ id: "a", placement: 1, amount: 1 }],
        },
      ],
      specialPrizes: [],
    });
    expect(errors.categories).toEqual({ open: { empty: "categoryEmpty" } });
    expect(hasPrizesErrors(errors)).toBe(true);
  });

  it("needs names, unique across categories and special prizes", () => {
    const errors = validatePrizes({
      categories: [
        { id: "x", name: " ", prizes: [] },
        {
          id: "y",
          name: "Open",
          prizes: [{ id: "a", placement: 1, amount: 1 }],
        },
      ],
      specialPrizes: [
        { id: "s", name: "open ", amount: 10 },
        { id: "t", name: "", amount: 10 },
      ],
    });
    expect(errors.categories).toEqual({
      x: { name: "categoryNameRequired", empty: "categoryEmpty" },
      y: { name: "nameDuplicate" },
    });
    expect(errors.specialPrizes).toEqual({
      s: { name: "nameDuplicate" },
      t: { name: "prizeNameRequired" },
    });
  });

  it("refuses special prizes with no placed prize beside them", () => {
    const data: PrizesData = {
      categories: [],
      specialPrizes: [{ id: "s", name: "Best Junior", amount: 10 }],
    };
    expect(validatePrizes(data).structure).toBe("structure");
    expect(
      validatePrizes({
        ...data,
        preservedCategories: [
          {
            name: "Mixed",
            is_oku: false,
            prizes: [
              { placement: 1, cash_cents: 1, items: [], description: null },
            ],
          },
        ],
      }).structure,
    ).toBeUndefined();
  });
});
