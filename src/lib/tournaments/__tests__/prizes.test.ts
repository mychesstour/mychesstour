import { describe, expect, it } from "vitest";
import {
  placementLabel,
  prizeCategoriesFromInput,
  prizeCategoryInputsOf,
  prizeLabel,
  prizesOnlyImproved,
  samePrizeCategories,
  specialWithoutPlacings,
  totalCashCents,
} from "../prizes";
import { prizeCategory, prizeRow } from "@/test/prizes";

const cash = (placement: number | null, cash_cents: number) => ({
  placement,
  cash_cents,
  items: [],
  description: null,
});

describe("prizeCategoriesFromInput", () => {
  it("trims names, drops repeated items and fills the defaults", () => {
    expect(
      prizeCategoriesFromInput([
        {
          name: " Open ",
          prizes: [
            { placement: 1, cash_cents: 30000 },
            { placement: 2, items: ["trophy", "trophy"], description: "  " },
          ],
        },
        {
          name: "Best Female",
          prizes: [{ items: ["other"], description: "A clock" }],
        },
      ]),
    ).toEqual({
      ok: true,
      categories: [
        {
          name: "Open",
          is_oku: false,
          prizes: [
            cash(1, 30000),
            {
              placement: 2,
              cash_cents: null,
              items: ["trophy"],
              description: null,
            },
          ],
        },
        {
          name: "Best Female",
          is_oku: false,
          prizes: [
            {
              placement: null,
              cash_cents: null,
              items: ["other"],
              description: "A clock",
            },
          ],
        },
      ],
    });
  });

  it("refuses what the table's constraints refuse", () => {
    const problem = (raw: unknown) => {
      const result = prizeCategoriesFromInput(raw);
      return result.ok ? null : result.problem;
    };
    expect(problem({})).toBe("notArray");
    expect(problem([{ name: " ", prizes: [] }])).toBe("name");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 1, cash_cents: 1 }],
        },
        { name: "open ", prizes: [{ placement: 1, cash_cents: 1 }] },
      ]),
    ).toBe("duplicateName");
    expect(problem([{ name: "Open" }])).toBe("notArray");
    expect(problem([{ name: "Open", is_oku: false, prizes: [] }])).toBe(
      "empty",
    );
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 0, cash_cents: 1 }],
        },
      ]),
    ).toBe("placement");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 1.5, cash_cents: 1 }],
        },
      ]),
    ).toBe("placement");
    expect(
      problem([
        {
          name: "Open",
          prizes: [
            { placement: 1, cash_cents: 1 },
            { placement: 1, cash_cents: 2 },
          ],
        },
      ]),
    ).toBe("duplicatePlacement");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ cash_cents: 1 }, { cash_cents: 2 }],
        },
      ]),
    ).toBe("duplicatePlacement");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 1, cash_cents: 0 }],
        },
      ]),
    ).toBe("cash");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 1, items: ["cup"] }],
        },
      ]),
    ).toBe("items");
    expect(
      problem([
        {
          name: "Open",
          is_oku: false,
          prizes: [{ placement: 1, items: ["other"] }],
        },
      ]),
    ).toBe("description");
    expect(
      problem([{ name: "Open", is_oku: false, prizes: [{ placement: 1 }] }]),
    ).toBe("noValue");
  });
});

describe("prizeCategoryInputsOf / samePrizeCategories", () => {
  const rows = [
    prizeCategory({
      id: "b",
      name: "Best Junior",
      sort_order: 1,
      prizes: [prizeRow({ id: "j", placement: null, cash_cents: 5000 })],
    }),
    prizeCategory({
      prizes: [
        prizeRow({ id: "2", placement: 2, cash_cents: 10000 }),
        prizeRow(),
      ],
    }),
  ];

  it("reads the rows in display order, by placement within a category", () => {
    expect(prizeCategoryInputsOf(rows)).toEqual([
      { name: "Open", is_oku: false, prizes: [cash(1, 30000), cash(2, 10000)] },
      { name: "Best Junior", is_oku: false, prizes: [cash(null, 5000)] },
    ]);
  });

  it("treats marking a category as an OKU prize as a change", () => {
    const saved = prizeCategoryInputsOf(rows);
    expect(
      samePrizeCategories(saved, [{ ...saved[0], is_oku: true }, saved[1]]),
    ).toBe(false);
  });

  it("compares the order of categories but not of the prizes inside one", () => {
    const saved = prizeCategoryInputsOf(rows);
    expect(
      samePrizeCategories(saved, [
        {
          name: "Open",
          is_oku: false,
          prizes: [cash(2, 10000), cash(1, 30000)],
        },
        { name: "Best Junior", is_oku: false, prizes: [cash(null, 5000)] },
      ]),
    ).toBe(true);
    expect(samePrizeCategories(saved, [...saved].reverse())).toBe(false);
    expect(
      samePrizeCategories(saved, [
        {
          name: "Open",
          is_oku: false,
          prizes: [cash(1, 30000), cash(2, 12000)],
        },
        saved[1],
      ]),
    ).toBe(false);
  });
});

describe("is_oku", () => {
  const category = (is_oku?: unknown) => ({
    name: "OKU",
    ...(is_oku === undefined ? {} : { is_oku }),
    prizes: [{ placement: 1, cash_cents: 100 }],
  });

  it("is off unless the organizer marks the category, whatever its name", () => {
    expect(
      [undefined, false, true].map((mark) => {
        const parsed = prizeCategoriesFromInput([category(mark)]);
        return parsed.ok && parsed.categories[0].is_oku;
      }),
    ).toEqual([false, false, true]);
  });

  it("refuses anything but true or false", () => {
    expect(prizeCategoriesFromInput([category("yes")])).toEqual({
      ok: false,
      problem: "isOku",
    });
  });

  it("can't change on a category that is kept", () => {
    const open = { name: "Open", is_oku: false, prizes: [cash(1, 100)] };
    expect(prizesOnlyImproved([open], [open])).toBe(true);
    expect(prizesOnlyImproved([open], [{ ...open, is_oku: true }])).toBe(false);
    expect(prizesOnlyImproved([{ ...open, is_oku: true }], [open])).toBe(false);
  });
});

describe("specialWithoutPlacings / totalCashCents", () => {
  it("flags special prizes with no placed prize beside them", () => {
    expect(specialWithoutPlacings([{ prizes: [cash(null, 5000)] }])).toBe(true);
    expect(
      specialWithoutPlacings([
        { prizes: [cash(null, 5000)] },
        { prizes: [cash(1, 100)] },
      ]),
    ).toBe(false);
    expect(specialWithoutPlacings(null)).toBe(false);
  });

  it("adds up the cash", () => {
    expect(
      totalCashCents([
        {
          prizes: [
            cash(1, 30000),
            { ...cash(2, 0), cash_cents: null, items: ["medal"] },
          ],
        },
        { prizes: [cash(null, 5000)] },
      ]),
    ).toBe(35000);
  });
});

describe("placementLabel / prizeLabel", () => {
  it("writes the placement as an ordinal", () => {
    expect(
      [1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map((n) => placementLabel(n, "en")),
    ).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "101st",
    ]);
    expect(placementLabel(2, "ms")).toBe("Tempat ke-2");
  });

  it("labels a placed and a special prize", () => {
    expect(prizeLabel("Open", 1, "en")).toBe("Open — 1st");
    expect(prizeLabel("Best Junior", null, "en")).toBe("Best Junior");
  });
});
