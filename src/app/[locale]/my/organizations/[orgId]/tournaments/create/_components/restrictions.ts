// Bidirectional mapping between the wizard's per-row restriction UI and the
// normalized shape stored in the DB and consumed by normalizeRestrictions /
// checkRestrictions at registration time.
//
// Persisting the normalized shape is what makes wizard-created restrictions
// actually enforce. The two shapes still differ in one way: an age row sets
// one end of the range ("min_age" or "max_age"), while a stored age item may
// carry both ({ type: "age", min, max }), so reading splits it into two rows
// and writing sends one item per row, which the server merges.

import type {
  PersistedRestriction,
  Restriction,
  RestrictionKind,
} from "../types";

/** The restriction kinds on offer, in the order the row's picker lists them. */
export const RESTRICTION_KINDS: RestrictionKind[] = [
  "min_age",
  "max_age",
  "max_rating",
  "gender",
  "nationality",
];

function toNumberOrNull(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export type RestrictionError = "valueRequired" | "wholeNumber" | "ageRange";

export function restrictionErrors(
  rows: ReadonlyArray<Restriction>,
): Record<string, RestrictionError> {
  const errors: Record<string, RestrictionError> = {};
  for (const { id, kind, value } of rows) {
    if (!value.trim()) {
      errors[id] = "valueRequired";
    } else if (
      NUMERIC_KINDS.includes(kind) &&
      restrictionNumber(value) === null
    ) {
      errors[id] = "wholeNumber";
    }
  }
  const minAge = ageLimit(rows, "min_age");
  const maxAge = ageLimit(rows, "max_age");
  if (minAge !== null && maxAge !== null && minAge >= maxAge) {
    for (const { id, kind } of rows) {
      if (kind === "max_age") errors[id] ??= "ageRange";
    }
  }
  return errors;
}

const NUMERIC_KINDS: RestrictionKind[] = ["min_age", "max_age", "max_rating"];

function restrictionNumber(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function ageLimit(
  rows: ReadonlyArray<Pick<Restriction, "kind" | "value">>,
  kind: "min_age" | "max_age",
): number | null {
  const row = rows.findLast((r) => r.kind === kind);
  return row ? restrictionNumber(row.value) : null;
}

/** Wizard rows → normalized restrictions for persistence. */
export function toPersistedRestrictions(
  rows: ReadonlyArray<Pick<Restriction, "kind" | "value">>,
): PersistedRestriction[] {
  return rows.map((r) => {
    const value = r.value.trim();
    switch (r.kind) {
      case "min_age":
        return { type: "age", min: toNumberOrNull(value) };
      case "max_age":
        return { type: "age", max: toNumberOrNull(value) };
      case "max_rating":
        return { type: "rating", max: toNumberOrNull(value) ?? 0 };
      case "gender":
        // checkRestrictions compares against the lowercase profile gender.
        return { type: "gender", value: value.toLowerCase() };
      case "nationality":
        return { type: "nationality", value };
    }
  });
}

/** Normalized restrictions (from the DB) → wizard rows for editing. */
export function fromPersistedRestrictions(
  items: ReadonlyArray<PersistedRestriction>,
): Restriction[] {
  const rows: Restriction[] = [];
  let idx = 0;
  const push = (kind: RestrictionKind, value: string) =>
    rows.push({ id: `r-${idx++}`, kind, value });

  for (const item of items) {
    switch (item.type) {
      case "age":
        if (item.min != null) push("min_age", String(item.min));
        if (item.max != null) push("max_age", String(item.max));
        break;
      case "rating":
        push("max_rating", String(item.max));
        break;
      case "gender":
        push("gender", item.value ?? "");
        break;
      case "nationality":
        push("nationality", item.value ?? "");
        break;
    }
  }
  return rows;
}
