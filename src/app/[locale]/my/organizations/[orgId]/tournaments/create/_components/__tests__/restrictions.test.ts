import { describe, expect, it } from "vitest";
import {
  ageLimit,
  restrictionErrors,
  toPersistedRestrictions,
  fromPersistedRestrictions,
} from "../restrictions";
import type { Restriction } from "../../types";
import { normalizeRestrictions } from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import {
  restrictionColumnsFromInput,
  restrictionsOf,
} from "@/lib/tournaments/restrictions";

const stripIds = (rows: Restriction[]) =>
  rows.map(({ kind, value }) => ({ kind, value }));

describe("toPersistedRestrictions", () => {
  it("maps each row kind to its normalized shape", () => {
    expect(
      toPersistedRestrictions([
        { kind: "min_age", value: "8" },
        { kind: "max_age", value: "18" },
        { kind: "max_rating", value: "2000" },
        { kind: "gender", value: "Female" },
        { kind: "nationality", value: "MY" },
      ]),
    ).toEqual([
      { type: "age", min: 8 },
      { type: "age", max: 18 },
      { type: "rating", max: 2000 },
      { type: "gender", value: "female" },
      { type: "nationality", value: "MY" },
    ]);
  });

  it("stores a null number for a blank numeric value", () => {
    expect(toPersistedRestrictions([{ kind: "max_age", value: "" }])).toEqual([
      { type: "age", max: null },
    ]);
  });
});

describe("fromPersistedRestrictions", () => {
  it("expands normalized restrictions back into wizard rows", () => {
    expect(
      stripIds(
        fromPersistedRestrictions([
          { type: "age", max: 18 },
          { type: "rating", max: 2000 },
          { type: "gender", value: "female" },
          { type: "nationality", value: "MY" },
        ]),
      ),
    ).toEqual([
      { kind: "max_age", value: "18" },
      { kind: "max_rating", value: "2000" },
      { kind: "gender", value: "female" },
      { kind: "nationality", value: "MY" },
    ]);
  });

  it("splits a stored age range into a min and a max row", () => {
    expect(
      stripIds(fromPersistedRestrictions([{ type: "age", min: 8, max: 12 }])),
    ).toEqual([
      { kind: "min_age", value: "8" },
      { kind: "max_age", value: "12" },
    ]);
  });

  it("reads a minimum age on its own without an empty max row (#1277)", () => {
    expect(
      stripIds(
        fromPersistedRestrictions([{ type: "age", min: 50, max: null }]),
      ),
    ).toEqual([{ kind: "min_age", value: "50" }]);
  });

  it("gives every row a distinct key", () => {
    const rows = fromPersistedRestrictions([
      { type: "rating", max: 2000 },
      { type: "age", max: 18 },
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });
});

describe("round-trip", () => {
  it("preserves rows through persist → hydrate", () => {
    const rows = [
      { kind: "min_age" as const, value: "8" },
      { kind: "max_age" as const, value: "18" },
      { kind: "max_rating" as const, value: "1800" },
      { kind: "nationality" as const, value: "MY" },
      { kind: "gender" as const, value: "female" },
    ];
    const roundTripped = stripIds(
      fromPersistedRestrictions(toPersistedRestrictions(rows)),
    );
    expect(roundTripped).toEqual(rows);
  });
});

describe("restrictionErrors", () => {
  const rows = (...values: [Restriction["kind"], string][]) =>
    values.map(([kind, value], i) => ({ id: `r${i}`, kind, value }));

  it("accepts a senior tournament and an age range", () => {
    expect(restrictionErrors(rows(["min_age", "50"]))).toEqual({});
    expect(
      restrictionErrors(rows(["min_age", "8"], ["max_age", "12"])),
    ).toEqual({});
  });

  it("asks for a value", () => {
    expect(restrictionErrors(rows(["nationality", " "]))).toEqual({
      r0: "valueRequired",
    });
  });

  it.each(["50+", "49.5", "0", "-5", "fifty"])(
    "refuses %s as a number",
    (value) => {
      expect(
        restrictionErrors(rows(["min_age", value], ["max_rating", value])),
      ).toEqual({ r0: "wholeNumber", r1: "wholeNumber" });
    },
  );

  it("refuses a maximum age at or below the minimum", () => {
    for (const max of ["50", "18"]) {
      expect(
        restrictionErrors(rows(["min_age", "50"], ["max_age", max])),
      ).toEqual({ r1: "ageRange" });
    }
  });
});

describe("ageLimit", () => {
  it("reads the last row of its kind, as the server does", () => {
    const rows = [
      { kind: "min_age" as const, value: "50" },
      { kind: "min_age" as const, value: "65" },
    ];
    expect(ageLimit(rows, "min_age")).toBe(65);
    expect(ageLimit(rows, "max_age")).toBeNull();
  });
});

describe("enforcement integration", () => {
  it("stores a minimum age and the date it is judged on (#1277)", () => {
    const stored = restrictionColumnsFromInput(
      toPersistedRestrictions([{ kind: "min_age", value: "50" }]),
      "december_31",
    );
    expect(stored).toMatchObject({
      ok: true,
      columns: { min_age: 50, max_age: null, age_cutoff: "december_31" },
    });
  });

  it("merges a min and a max row into one age range", () => {
    const stored = restrictionColumnsFromInput(
      toPersistedRestrictions([
        { kind: "min_age", value: "8" },
        { kind: "max_age", value: "12" },
      ]),
    );
    expect(stored).toMatchObject({
      ok: true,
      columns: { min_age: 8, max_age: 12 },
    });
  });

  it("produces restrictions that normalizeRestrictions actually recognizes", () => {
    // The bug this fixes: wizard restrictions were stored as unrecognized UI
    // labels. The mapped output must normalize to enforceable fields.
    const persisted = toPersistedRestrictions([
      { kind: "nationality", value: "MY" },
      { kind: "max_age", value: "18" },
    ]);
    const stored = restrictionColumnsFromInput(persisted);
    expect(stored.ok).toBe(true);
    expect(
      normalizeRestrictions(stored.ok ? restrictionsOf(stored.columns) : null),
    ).toEqual({
      nationality: "MY",
      max_age: 18,
      age_cutoff: "january_1",
    });
  });
});
