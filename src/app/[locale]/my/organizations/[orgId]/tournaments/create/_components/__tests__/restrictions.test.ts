import { describe, expect, it } from "vitest";
import {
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
        { kind: "max_age", value: "18" },
        { kind: "max_rating", value: "2000" },
        { kind: "gender", value: "Female" },
        { kind: "nationality", value: "MY" },
      ]),
    ).toEqual([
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

  it("keeps the top of a stored age range as the max age row", () => {
    expect(
      stripIds(fromPersistedRestrictions([{ type: "age", min: 8, max: 12 }])),
    ).toEqual([{ kind: "max_age", value: "12" }]);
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

describe("enforcement integration", () => {
  it("produces restrictions that normalizeRestrictions actually recognizes", () => {
    // The bug this fixes: wizard restrictions were stored as unrecognized UI
    // labels. The mapped output must normalize to enforceable fields.
    const persisted = toPersistedRestrictions([
      { kind: "nationality", value: "MY" },
      { kind: "max_age", value: "18" },
    ]);
    const stored = restrictionColumnsFromInput(persisted, "2027-03-01");
    expect(stored.ok).toBe(true);
    expect(
      normalizeRestrictions(stored.ok ? restrictionsOf(stored.columns) : null),
    ).toEqual({
      nationality: "MY",
      max_age: 18,
      age_cutoff_date: "2027-01-01",
    });
  });
});
