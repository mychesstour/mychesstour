import type { PrizeCategoryRow, PrizeRow } from "@/lib/tournaments/prizes";

export function prizeRow(overrides: Partial<PrizeRow> = {}): PrizeRow {
  return {
    id: "prize-1",
    placement: 1,
    cash_cents: 30000,
    items: [],
    description: null,
    ...overrides,
  };
}

export function prizeCategory(
  overrides: Partial<PrizeCategoryRow> = {},
): PrizeCategoryRow {
  return {
    id: "category-1",
    name: "Open",
    sort_order: 0,
    is_oku: false,
    prizes: [prizeRow()],
    ...overrides,
  };
}
