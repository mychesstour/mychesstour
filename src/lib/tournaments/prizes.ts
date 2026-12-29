import type { Database } from "@/services/supabase/database.types";

export type PrizeItem = Database["public"]["Enums"]["prize_item"];

export const PRIZE_ITEMS: readonly PrizeItem[] = [
  "trophy",
  "medal",
  "certificate",
  "other",
];

const NAME_MAX = 255;
const DESCRIPTION_MAX = 255;
const MAX_PLACEMENT = 32767;

export interface PrizeInput {
  placement: number | null;
  cash_cents: number | null;
  items: PrizeItem[];
  description: string | null;
}

export interface PrizeCategoryInput {
  name: string;
  is_oku: boolean;
  prizes: PrizeInput[];
}

export interface PrizeRow extends PrizeInput {
  id: string;
}

export interface PrizeCategoryRow {
  id: string;
  name: string;
  sort_order: number;
  is_oku: boolean;
  prizes: PrizeRow[];
}

type PrizesProblem =
  | "notArray"
  | "name"
  | "duplicateName"
  | "isOku"
  | "empty"
  | "placement"
  | "duplicatePlacement"
  | "cash"
  | "items"
  | "description"
  | "noValue";

type PrizesResult =
  | { ok: true; categories: PrizeCategoryInput[] }
  | { ok: false; problem: PrizesProblem };

function parsePrize(raw: unknown): PrizeInput | PrizesProblem {
  if (!raw || typeof raw !== "object") return "noValue";
  const r = raw as Record<string, unknown>;

  const placement = r.placement ?? null;
  if (
    placement !== null &&
    (typeof placement !== "number" ||
      !Number.isInteger(placement) ||
      placement < 1 ||
      placement > MAX_PLACEMENT)
  ) {
    return "placement";
  }

  const cash = r.cash_cents ?? null;
  if (
    cash !== null &&
    (typeof cash !== "number" || !Number.isInteger(cash) || cash <= 0)
  ) {
    return "cash";
  }

  const rawItems = r.items ?? [];
  if (
    !Array.isArray(rawItems) ||
    rawItems.some((i) => !PRIZE_ITEMS.includes(i as PrizeItem))
  ) {
    return "items";
  }
  const items = [...new Set(rawItems as PrizeItem[])];

  const rawDescription = r.description ?? null;
  if (rawDescription !== null && typeof rawDescription !== "string") {
    return "description";
  }
  const description = rawDescription?.trim() || null;
  if (description && description.length > DESCRIPTION_MAX) {
    return "description";
  }
  if (items.includes("other") && !description) return "description";

  if (cash === null && items.length === 0) return "noValue";

  return {
    placement: placement as number | null,
    cash_cents: cash as number | null,
    items,
    description,
  };
}

export function prizeCategoriesFromInput(raw: unknown): PrizesResult {
  if (!Array.isArray(raw)) return { ok: false, problem: "notArray" };
  const names = new Set<string>();
  const categories: PrizeCategoryInput[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      return { ok: false, problem: "name" };
    }
    const r = entry as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (!name || name.length > NAME_MAX) return { ok: false, problem: "name" };
    const key = name.toLowerCase();
    if (names.has(key)) return { ok: false, problem: "duplicateName" };
    names.add(key);

    const is_oku = r.is_oku ?? false;
    if (typeof is_oku !== "boolean") return { ok: false, problem: "isOku" };

    if (!Array.isArray(r.prizes)) return { ok: false, problem: "notArray" };
    if (r.prizes.length === 0) return { ok: false, problem: "empty" };
    const placements = new Set<number | null>();
    const prizes: PrizeInput[] = [];
    for (const rawPrize of r.prizes) {
      const prize = parsePrize(rawPrize);
      if (typeof prize === "string") return { ok: false, problem: prize };
      if (placements.has(prize.placement)) {
        return { ok: false, problem: "duplicatePlacement" };
      }
      placements.add(prize.placement);
      prizes.push(prize);
    }
    categories.push({ name, is_oku, prizes });
  }
  return { ok: true, categories };
}

function byPlacement(a: PrizeInput, b: PrizeInput): number {
  return (
    (a.placement ?? Number.MAX_SAFE_INTEGER) -
    (b.placement ?? Number.MAX_SAFE_INTEGER)
  );
}

export function sortedPrizeCategories(
  rows: readonly PrizeCategoryRow[] | null | undefined,
): PrizeCategoryRow[] {
  return [...(rows ?? [])]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((category) => ({
      ...category,
      prizes: [...category.prizes].sort(byPlacement),
    }));
}

export function prizeCategoryInputsOf(
  rows: readonly PrizeCategoryRow[] | null | undefined,
): PrizeCategoryInput[] {
  return sortedPrizeCategories(rows).map((category) => ({
    name: category.name,
    is_oku: category.is_oku,
    prizes: category.prizes.map((prize) => ({
      placement: prize.placement,
      cash_cents: prize.cash_cents,
      items: [...prize.items],
      description: prize.description,
    })),
  }));
}

function prizeKey(prize: PrizeInput): string {
  return JSON.stringify([
    prize.placement,
    prize.cash_cents,
    [...prize.items].sort(),
    prize.description,
  ]);
}

export function samePrizeCategories(
  a: readonly PrizeCategoryInput[],
  b: readonly PrizeCategoryInput[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((category, index) => {
    const other = b[index];
    if (category.name.trim() !== other.name.trim()) return false;
    if (category.is_oku !== other.is_oku) return false;
    if (category.prizes.length !== other.prizes.length) return false;
    const keys = category.prizes.map(prizeKey).sort();
    const otherKeys = other.prizes.map(prizeKey).sort();
    return keys.every((key, i) => key === otherKeys[i]);
  });
}

function keepsPrize(before: PrizeInput, after: PrizeInput): boolean {
  return (
    after.placement === before.placement &&
    (after.cash_cents ?? 0) >= (before.cash_cents ?? 0) &&
    before.items.every((item) => after.items.includes(item)) &&
    (after.description ?? "").includes(before.description ?? "")
  );
}

export function prizesOnlyImproved(
  before: readonly PrizeCategoryInput[],
  after: readonly PrizeCategoryInput[],
): boolean {
  const key = (name: string) => name.trim().toLowerCase();
  const byName = new Map(after.map((c) => [key(c.name), c]));
  return before.every((category) => {
    const next = byName.get(key(category.name));
    if (!next) return category.prizes.length === 0;
    return (
      next.is_oku === category.is_oku &&
      category.prizes.every((prize) =>
        next.prizes.some((other) => keepsPrize(prize, other)),
      )
    );
  });
}

export function isSpecialCategory(category: {
  prizes: readonly PrizeInput[];
}): boolean {
  return category.prizes.length === 1 && category.prizes[0].placement === null;
}

export function specialWithoutPlacings(
  categories: readonly { prizes: readonly PrizeInput[] }[] | null | undefined,
): boolean {
  const list = categories ?? [];
  return (
    list.some(isSpecialCategory) &&
    !list.some((c) => c.prizes.some((p) => p.placement !== null))
  );
}

export function totalCashCents(
  categories: readonly { prizes: readonly PrizeInput[] }[] | null | undefined,
): number {
  return (categories ?? []).reduce(
    (sum, c) => sum + c.prizes.reduce((s, p) => s + (p.cash_cents ?? 0), 0),
    0,
  );
}

const EN_ORDINAL = new Intl.PluralRules("en", { type: "ordinal" });
const EN_SUFFIX: Record<string, string> = {
  one: "st",
  two: "nd",
  few: "rd",
  other: "th",
};

export function placementLabel(placement: number, locale: string): string {
  if (locale === "ms") return `Tempat ke-${placement}`;
  return `${placement}${EN_SUFFIX[EN_ORDINAL.select(placement)] ?? "th"}`;
}

export function prizeLabel(
  category: string,
  placement: number | null,
  locale: string,
): string {
  return placement === null
    ? category
    : `${category} — ${placementLabel(placement, locale)}`;
}
