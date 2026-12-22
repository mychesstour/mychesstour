import { normalizeCountryCode } from "@/lib/reference/countries";

type RestrictionInput = {
  type?: unknown;
  value?: unknown;
  min?: unknown;
  max?: unknown;
};

export interface RestrictionColumns {
  max_rating: number | null;
  min_age: number | null;
  max_age: number | null;
  age_cutoff_date: string | null;
  nationality: string | null;
  gender: "male" | "female" | null;
}

export const RESTRICTION_COLUMN_KEYS = [
  "max_rating",
  "min_age",
  "max_age",
  "age_cutoff_date",
  "nationality",
  "gender",
] as const;

export const NO_RESTRICTIONS: RestrictionColumns = {
  max_rating: null,
  min_age: null,
  max_age: null,
  age_cutoff_date: null,
  nationality: null,
  gender: null,
};

export type RestrictionItem =
  | { type: "age"; min?: number | null; max?: number | null }
  | { type: "rating"; max: number }
  | { type: "gender"; value: string }
  | { type: "nationality"; value: string };

export interface RestrictionSummary {
  min_age?: number;
  max_age?: number;
  max_rating?: number;
  gender?: string;
  nationality?: string;
  age_cutoff_date?: string;
}

type ColumnsResult =
  | { ok: true; columns: RestrictionColumns }
  | { ok: false; reason: "nationality" | "invalid" };

function positiveSmallint(raw: unknown): number | null | undefined {
  if (raw == null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw)) return undefined;
  return raw > 0 && raw <= 32767 ? raw : undefined;
}

export function ageCutoffDate(
  startDate: string | null,
  now: Date = new Date(),
): string {
  const year = startDate ? startDate.slice(0, 4) : String(now.getUTCFullYear());
  return `${year}-01-01`;
}

export function restrictionColumnsFromInput(
  raw: unknown,
  startDate: string | null,
): ColumnsResult {
  const columns: RestrictionColumns = { ...NO_RESTRICTIONS };
  if (raw == null) return { ok: true, columns };
  if (!Array.isArray(raw)) return { ok: false, reason: "invalid" };

  for (const item of raw as RestrictionInput[]) {
    switch (item?.type) {
      case "age": {
        const min = positiveSmallint(item.min);
        const max = positiveSmallint(item.max);
        if (min === undefined || max === undefined) {
          return { ok: false, reason: "invalid" };
        }
        if (min != null) columns.min_age = min;
        if (max != null) columns.max_age = max;
        break;
      }
      case "rating": {
        if (item.min != null) return { ok: false, reason: "invalid" };
        const max = positiveSmallint(item.max);
        if (max === undefined) return { ok: false, reason: "invalid" };
        if (max != null) columns.max_rating = max;
        break;
      }
      case "gender": {
        const gender =
          typeof item.value === "string" ? item.value.trim().toLowerCase() : "";
        if (gender !== "male" && gender !== "female") {
          return { ok: false, reason: "invalid" };
        }
        columns.gender = gender;
        break;
      }
      case "nationality": {
        const code = normalizeCountryCode(item.value);
        if (!code) return { ok: false, reason: "nationality" };
        columns.nationality = code;
        break;
      }
      default:
        return { ok: false, reason: "invalid" };
    }
  }

  if (
    columns.min_age != null &&
    columns.max_age != null &&
    columns.min_age >= columns.max_age
  ) {
    return { ok: false, reason: "invalid" };
  }
  if (columns.min_age != null || columns.max_age != null) {
    columns.age_cutoff_date = ageCutoffDate(startDate);
  }
  return { ok: true, columns };
}

export function restrictionsOf(
  row: Partial<RestrictionColumns>,
): RestrictionSummary | null {
  const summary: RestrictionSummary = {};
  if (row.min_age != null) summary.min_age = row.min_age;
  if (row.max_age != null) summary.max_age = row.max_age;
  if (row.max_rating != null) summary.max_rating = row.max_rating;
  if (row.gender != null) summary.gender = row.gender;
  if (row.nationality != null) summary.nationality = row.nationality;
  if (Object.keys(summary).length === 0) return null;
  if (row.age_cutoff_date != null) {
    summary.age_cutoff_date = row.age_cutoff_date;
  }
  return summary;
}

export function restrictionItemsOf(
  row: Partial<RestrictionColumns>,
): RestrictionItem[] {
  const items: RestrictionItem[] = [];
  if (row.min_age != null || row.max_age != null) {
    items.push({
      type: "age",
      min: row.min_age ?? null,
      max: row.max_age ?? null,
    });
  }
  if (row.max_rating != null)
    items.push({ type: "rating", max: row.max_rating });
  if (row.gender != null) items.push({ type: "gender", value: row.gender });
  if (row.nationality != null) {
    items.push({ type: "nationality", value: row.nationality });
  }
  return items;
}
