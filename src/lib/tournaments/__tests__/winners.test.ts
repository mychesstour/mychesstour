import { describe, expect, it } from "vitest";
import {
  declaredPrizeOptions,
  prizeKey,
  prizeLabel,
  resultsWindow,
} from "../winners";
import type { PrizesJson } from "../prize-funding";

const PRIZES: PrizesJson = {
  categories: [
    {
      name: " Open ",
      entries: [
        { place: "1st", amount_cents: 30000 },
        { place: "2nd", amount_cents: 0 },
        { place: "3rd" },
        { place: " ", amount_cents: 100 },
      ],
    },
    { name: "", entries: [{ place: "1st", amount_cents: 500 }] },
  ],
  special: [
    { name: "Best Junior", amount_cents: 5000 },
    { name: "Best Female" },
    { name: "  " },
  ],
};

describe("declaredPrizeOptions", () => {
  it("lists every named prize with a place, with or without money", () => {
    expect(declaredPrizeOptions(PRIZES)).toEqual([
      {
        key: "Open|1st",
        category: "Open",
        place: "1st",
        amount_cents: 30000,
        awardedByPlatform: false,
      },
      {
        key: "Open|2nd",
        category: "Open",
        place: "2nd",
        amount_cents: 0,
        awardedByPlatform: false,
      },
      {
        key: "Open|3rd",
        category: "Open",
        place: "3rd",
        amount_cents: 0,
        awardedByPlatform: false,
      },
      {
        key: "Best Junior|",
        category: "Best Junior",
        place: null,
        amount_cents: 5000,
        awardedByPlatform: false,
      },
      {
        key: "Best Female|",
        category: "Best Female",
        place: null,
        amount_cents: 0,
        awardedByPlatform: false,
      },
    ]);
  });

  it("marks only a platform tournament's money prizes as awarded by the platform", () => {
    const options = declaredPrizeOptions({
      ...PRIZES,
      distribution: "platform",
    });
    expect(
      options.filter((o) => o.awardedByPlatform).map((o) => o.key),
    ).toEqual(["Open|1st", "Best Junior|"]);
  });

  it("lists a repeated prize once", () => {
    expect(
      declaredPrizeOptions({
        categories: [
          { name: "Open", entries: [{ place: "1st" }, { place: "1st " }] },
        ],
      }),
    ).toHaveLength(1);
  });

  it("is empty without prizes", () => {
    expect(declaredPrizeOptions(null)).toEqual([]);
    expect(declaredPrizeOptions({})).toEqual([]);
  });
});

describe("prizeKey and prizeLabel", () => {
  it("key a prize by its trimmed category and place", () => {
    expect(prizeKey(" Open ", " 1st ")).toBe("Open|1st");
    expect(prizeKey("Best Junior", null)).toBe("Best Junior|");
  });

  it("label a place and a special prize", () => {
    expect(prizeLabel("Open", "1st")).toBe("Open — 1st");
    expect(prizeLabel("Best Junior", null)).toBe("Best Junior");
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
      finalAfter: "2027-01-09",
    });
  });

  it("is final from the 31st day after the last day of play", () => {
    expect(resultsWindow("2026-12-10", "2027-01-09").state).toBe("open");
    expect(resultsWindow("2026-12-10", "2027-01-10")).toEqual({
      state: "final",
    });
  });
});
