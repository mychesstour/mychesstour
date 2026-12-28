import { describe, expect, it } from "vitest";
import { prizeOptions, resultsWindow } from "../winners";
import { prizeCategory, prizeRow } from "@/test/prizes";

describe("prizeOptions", () => {
  it("lists every prize in display order, by placement within a category", () => {
    expect(
      prizeOptions([
        prizeCategory({
          id: "special",
          name: "Best Junior",
          sort_order: 1,
          is_oku: true,
          prizes: [
            prizeRow({
              id: "junior",
              placement: null,
              cash_cents: null,
              items: ["trophy"],
            }),
          ],
        }),
        prizeCategory({
          prizes: [
            prizeRow({ id: "second", placement: 2, cash_cents: 10000 }),
            prizeRow({ id: "first", placement: 1 }),
          ],
        }),
      ]),
    ).toEqual([
      {
        id: "first",
        category: "Open",
        is_oku: false,
        placement: 1,
        cash_cents: 30000,
      },
      {
        id: "second",
        category: "Open",
        is_oku: false,
        placement: 2,
        cash_cents: 10000,
      },
      {
        id: "junior",
        category: "Best Junior",
        is_oku: true,
        placement: null,
        cash_cents: null,
      },
    ]);
  });

  it("is empty without prizes", () => {
    expect(prizeOptions(null)).toEqual([]);
    expect(prizeOptions([])).toEqual([]);
  });
});

describe("resultsWindow", () => {
  it("opens on the last day of play", () => {
    expect(resultsWindow("2026-12-10", "2026-12-09")).toEqual({
      state: "not_finished",
      opensOn: "2026-12-10",
    });
    expect(resultsWindow("2026-12-10", "2026-12-10")).toEqual({
      state: "open",
      finalAfter: "2026-12-12",
    });
  });

  it("is final from the 3rd day after the last day of play", () => {
    expect(resultsWindow("2026-12-10", "2026-12-12").state).toBe("open");
    expect(resultsWindow("2026-12-10", "2026-12-13")).toEqual({
      state: "final",
    });
  });
});
