import {
  isSpecialCategory,
  sortedPrizeCategories,
  type PrizeCategoryInput,
  type PrizeCategoryRow,
  type PrizeInput,
} from "@/lib/tournaments/prizes";
import type { PrizeRow, PrizesData, SpecialPrize } from "../types";

function cashCents(amount: number | ""): number | null {
  if (amount === "") return null;
  const cents = Math.round(Number(amount) * 100);
  return cents > 0 ? cents : null;
}

function prizeOf(
  row: Pick<PrizeRow, "amount" | "items" | "description">,
  placement: number | null,
): PrizeInput {
  return {
    placement,
    cash_cents: cashCents(row.amount),
    items: row.items ?? [],
    description: row.description ?? null,
  };
}

export function toPrizeCategories(data: PrizesData): PrizeCategoryInput[] {
  return [
    ...data.categories.map((category) => ({
      name: category.name.trim(),
      is_oku: category.is_oku ?? false,
      prizes: category.prizes.map((row) =>
        prizeOf(row, row.placement === "" ? null : Number(row.placement)),
      ),
    })),
    ...data.specialPrizes.map((special) => ({
      name: special.name.trim(),
      is_oku: special.is_oku ?? false,
      prizes: [prizeOf(special, null)],
    })),
    ...(data.preservedCategories ?? []),
  ];
}

function amountOf(prize: PrizeInput): number | "" {
  return prize.cash_cents === null ? "" : prize.cash_cents / 100;
}

export function fromPrizeCategories(
  rows: readonly PrizeCategoryRow[] | null | undefined,
): PrizesData {
  const data: Required<PrizesData> = {
    categories: [],
    specialPrizes: [],
    preservedCategories: [],
  };
  for (const category of sortedPrizeCategories(rows)) {
    if (isSpecialCategory(category)) {
      const prize = category.prizes[0];
      const special: SpecialPrize = {
        id: `special-${category.id}`,
        name: category.name,
        is_oku: category.is_oku,
        amount: amountOf(prize),
        items: prize.items,
        description: prize.description,
      };
      data.specialPrizes.push(special);
    } else if (category.prizes.every((prize) => prize.placement !== null)) {
      data.categories.push({
        id: `category-${category.id}`,
        name: category.name,
        is_oku: category.is_oku,
        prizes: category.prizes.map((prize) => ({
          id: `prize-${prize.id}`,
          placement: prize.placement ?? "",
          amount: amountOf(prize),
          items: prize.items,
          description: prize.description,
        })),
      });
    } else {
      data.preservedCategories.push({
        name: category.name,
        is_oku: category.is_oku,
        prizes: category.prizes.map(
          ({ placement, cash_cents, items, description }) => ({
            placement,
            cash_cents,
            items,
            description,
          }),
        ),
      });
    }
  }
  return data;
}
