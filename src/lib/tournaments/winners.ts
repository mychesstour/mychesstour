import type { PrizesJson } from "./prize-funding";
import { addCalendarDays } from "./datetime";

export const RESULTS_CORRECTION_DAYS = 30;

export interface DeclaredPrizeOption {
  key: string;
  category: string;
  place: string | null;
  amount_cents: number;
  awardedByPlatform: boolean;
}

export function prizeKey(category: string, place: string | null): string {
  return `${category.trim()}|${place?.trim() ?? ""}`;
}

export function prizeLabel(category: string, place: string | null): string {
  return place ? `${category} — ${place}` : category;
}

export function declaredPrizeOptions(
  prizes: PrizesJson | null | undefined,
): DeclaredPrizeOption[] {
  const platform = prizes?.distribution === "platform";
  const out: DeclaredPrizeOption[] = [];
  const seen = new Set<string>();
  const add = (category: string, place: string | null, cents: number) => {
    const key = prizeKey(category, place);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key,
      category: category.trim(),
      place: place?.trim() || null,
      amount_cents: cents,
      awardedByPlatform: platform && cents > 0,
    });
  };
  for (const cat of prizes?.categories ?? []) {
    if (!cat.name?.trim()) continue;
    for (const entry of cat.entries ?? []) {
      if (!entry.place?.trim()) continue;
      add(cat.name, entry.place, Math.max(0, entry.amount_cents ?? 0));
    }
  }
  for (const sp of prizes?.special ?? []) {
    if (!sp.name?.trim()) continue;
    add(sp.name, null, Math.max(0, sp.amount_cents ?? 0));
  }
  return out;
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
