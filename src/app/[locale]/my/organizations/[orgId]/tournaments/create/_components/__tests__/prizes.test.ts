import { describe, expect, it } from "vitest";
import { fromPrizeCategories, toPrizeCategories } from "../prizes";
import { prizeCategory, prizeRow } from "@/test/prizes";

describe("toPrizeCategories", () => {
  it("sends placed categories, then each special prize as a category of its own", () => {
    expect(
      toPrizeCategories({
        categories: [
          {
            id: "c",
            name: " Open ",
            prizes: [
              { id: "a", placement: 1, amount: 300 },
              { id: "b", placement: 2, amount: "", items: ["medal"] },
              { id: "c", placement: 3, amount: 0.004 },
            ],
          },
        ],
        specialPrizes: [{ id: "s", name: "Best Junior", amount: 50.5 }],
        preservedCategories: [
          {
            name: "Mixed",
            prizes: [
              {
                placement: null,
                cash_cents: 100,
                items: [],
                description: null,
              },
            ],
          },
        ],
      }),
    ).toEqual([
      {
        name: "Open",
        prizes: [
          { placement: 1, cash_cents: 30000, items: [], description: null },
          {
            placement: 2,
            cash_cents: null,
            items: ["medal"],
            description: null,
          },
          { placement: 3, cash_cents: null, items: [], description: null },
        ],
      },
      {
        name: "Best Junior",
        prizes: [
          { placement: null, cash_cents: 5050, items: [], description: null },
        ],
      },
      {
        name: "Mixed",
        prizes: [
          { placement: null, cash_cents: 100, items: [], description: null },
        ],
      },
    ]);
  });
});

describe("fromPrizeCategories", () => {
  it("reads placed categories, special prizes and leaves any other shape as it is", () => {
    const data = fromPrizeCategories([
      prizeCategory({
        id: "mixed",
        name: "Mixed",
        sort_order: 2,
        prizes: [
          prizeRow({ id: "m1" }),
          prizeRow({ id: "m2", placement: null }),
        ],
      }),
      prizeCategory({
        id: "junior",
        name: "Best Junior",
        sort_order: 1,
        prizes: [
          prizeRow({
            id: "j",
            placement: null,
            cash_cents: null,
            items: ["trophy"],
          }),
        ],
      }),
      prizeCategory({
        prizes: [prizeRow({ id: "o1", description: "Plus a clock" })],
      }),
    ]);
    expect(data).toEqual({
      categories: [
        {
          id: "category-category-1",
          name: "Open",
          prizes: [
            {
              id: "prize-o1",
              placement: 1,
              amount: 300,
              items: [],
              description: "Plus a clock",
            },
          ],
        },
      ],
      specialPrizes: [
        {
          id: "special-junior",
          name: "Best Junior",
          amount: "",
          items: ["trophy"],
          description: null,
        },
      ],
      preservedCategories: [
        {
          name: "Mixed",
          prizes: [
            { placement: 1, cash_cents: 30000, items: [], description: null },
            {
              placement: null,
              cash_cents: 30000,
              items: [],
              description: null,
            },
          ],
        },
      ],
    });
  });

  it("round-trips what it reads", () => {
    const rows = [
      prizeCategory({
        prizes: [
          prizeRow(),
          prizeRow({
            id: "p2",
            placement: 2,
            cash_cents: null,
            items: ["medal"],
          }),
        ],
      }),
      prizeCategory({
        id: "junior",
        name: "Best Junior",
        sort_order: 1,
        prizes: [prizeRow({ id: "j", placement: null, cash_cents: 5000 })],
      }),
    ];
    expect(toPrizeCategories(fromPrizeCategories(rows))).toEqual([
      {
        name: "Open",
        prizes: [
          { placement: 1, cash_cents: 30000, items: [], description: null },
          {
            placement: 2,
            cash_cents: null,
            items: ["medal"],
            description: null,
          },
        ],
      },
      {
        name: "Best Junior",
        prizes: [
          { placement: null, cash_cents: 5000, items: [], description: null },
        ],
      },
    ]);
  });

  it("is empty without prizes", () => {
    expect(fromPrizeCategories(null)).toEqual({
      categories: [],
      specialPrizes: [],
      preservedCategories: [],
    });
  });
});
