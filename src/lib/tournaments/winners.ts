import { addCalendarDays } from "./datetime";
import { sortedPrizeCategories, type PrizeCategoryRow } from "./prizes";

export const RESULTS_CORRECTION_DAYS = 2;

export interface PrizeOption {
  id: string;
  category: string;
  is_oku: boolean;
  placement: number | null;
  cash_cents: number | null;
}

export function prizeOptions(
  categories: readonly PrizeCategoryRow[] | null | undefined,
): PrizeOption[] {
  return sortedPrizeCategories(categories).flatMap((category) =>
    category.prizes.map((prize) => ({
      id: prize.id,
      category: category.name,
      is_oku: category.is_oku,
      placement: prize.placement,
      cash_cents: prize.cash_cents,
    })),
  );
}

export function lastExportDay(endDate: string): string {
  return addCalendarDays(endDate, RESULTS_CORRECTION_DAYS);
}

export type ResultsWindow =
  | { state: "not_finished"; opensOn: string }
  | { state: "open"; finalAfter: string }
  | { state: "final" };

export function resultsWindow(endDate: string, today: string): ResultsWindow {
  if (today < endDate) return { state: "not_finished", opensOn: endDate };
  const finalAfter = addCalendarDays(endDate, RESULTS_CORRECTION_DAYS);
  return today > finalAfter
    ? { state: "final" }
    : { state: "open", finalAfter };
}
