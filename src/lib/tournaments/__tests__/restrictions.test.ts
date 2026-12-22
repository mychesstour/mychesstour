import { describe, expect, it } from "vitest";
import {
  NO_RESTRICTIONS,
  ageCutoffDate,
  restrictionColumnsFromInput,
  restrictionItemsOf,
  restrictionsOf,
} from "../restrictions";

describe("restrictionColumnsFromInput", () => {
  it("clears every column when there are no restrictions", () => {
    expect(restrictionColumnsFromInput(undefined, "2027-03-01")).toEqual({
      ok: true,
      columns: NO_RESTRICTIONS,
    });
    expect(restrictionColumnsFromInput([], "2027-03-01")).toEqual({
      ok: true,
      columns: NO_RESTRICTIONS,
    });
  });

  it("maps each restriction to its column, the nationality as an upper-case alpha-2 code", () => {
    expect(
      restrictionColumnsFromInput(
        [
          { type: "nationality", value: "my" },
          { type: "age", max: 12 },
          { type: "rating", max: 1800 },
          { type: "gender", value: "Female" },
        ],
        "2027-03-01",
      ),
    ).toEqual({
      ok: true,
      columns: {
        max_rating: 1800,
        min_age: null,
        max_age: 12,
        age_cutoff_date: "2027-01-01",
        nationality: "MY",
        gender: "female",
      },
    });
  });

  it("counts ages on 1 January of the start year", () => {
    const result = restrictionColumnsFromInput(
      [{ type: "age", min: 8, max: 12 }],
      "2026-12-30",
    );
    expect(result).toMatchObject({
      ok: true,
      columns: { min_age: 8, max_age: 12, age_cutoff_date: "2026-01-01" },
    });
  });

  it.each(["Malaysia", "MYS", "XX", "", undefined])(
    "refuses a nationality of %s",
    (value) => {
      expect(
        restrictionColumnsFromInput([{ type: "nationality", value }], null),
      ).toEqual({ ok: false, reason: "nationality" });
    },
  );

  it.each([
    ["a minimum rating", [{ type: "rating", min: 1200 }]],
    ["a zero rating", [{ type: "rating", max: 0 }]],
    ["a fractional age", [{ type: "age", max: 12.5 }]],
    ["an age range the wrong way round", [{ type: "age", min: 12, max: 8 }]],
    ["an unknown gender", [{ type: "gender", value: "other" }]],
    ["an unknown kind", [{ type: "titles", value: "GM" }]],
    ["something that isn't a list", { type: "age", max: 12 }],
  ])("refuses %s", (_label, raw) => {
    expect(restrictionColumnsFromInput(raw, "2027-03-01")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("ageCutoffDate", () => {
  it("is 1 January of the start year, or of this year with no start date", () => {
    expect(ageCutoffDate("2027-08-15")).toBe("2027-01-01");
    expect(ageCutoffDate(null, new Date("2026-12-22T00:00:00Z"))).toBe(
      "2026-01-01",
    );
  });
});

describe("restrictionsOf", () => {
  it("is nothing when no restriction is set", () => {
    expect(restrictionsOf(NO_RESTRICTIONS)).toBeNull();
  });

  it("names only the restrictions that are set, with the age cutoff", () => {
    expect(
      restrictionsOf({
        ...NO_RESTRICTIONS,
        max_age: 12,
        age_cutoff_date: "2027-01-01",
        nationality: "MY",
      }),
    ).toEqual({
      max_age: 12,
      nationality: "MY",
      age_cutoff_date: "2027-01-01",
    });
  });
});

describe("restrictionItemsOf", () => {
  it("lists the restrictions as the wizard edits them", () => {
    expect(
      restrictionItemsOf({
        max_rating: 1800,
        min_age: null,
        max_age: 12,
        age_cutoff_date: "2027-01-01",
        nationality: "MY",
        gender: "female",
      }),
    ).toEqual([
      { type: "age", min: null, max: 12 },
      { type: "rating", max: 1800 },
      { type: "gender", value: "female" },
      { type: "nationality", value: "MY" },
    ]);
    expect(restrictionItemsOf(NO_RESTRICTIONS)).toEqual([]);
  });
});
