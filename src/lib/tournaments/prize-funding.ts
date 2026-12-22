export const PRIZE_FUNDING_SOURCES = ["sponsor", "grant", "organizer"] as const;
export type PrizeFundingSource = (typeof PRIZE_FUNDING_SOURCES)[number];

export interface PrizeFunding {
  source: PrizeFundingSource;
  funder_name: string;
}

interface PrizeEntry {
  place?: string;
  amount_cents?: number;
}

interface PrizeCategoryJson {
  name?: string;
  funding?: PrizeFunding | null;
  entries?: PrizeEntry[];
}

interface SpecialPrizeJson {
  name?: string;
  funding?: PrizeFunding | null;
  amount_cents?: number;
}

export type PrizesJson = {
  categories?: PrizeCategoryJson[];
  special?: SpecialPrizeJson[];
};

export function isPrizeFundingSource(v: unknown): v is PrizeFundingSource {
  return (
    typeof v === "string" &&
    (PRIZE_FUNDING_SOURCES as readonly string[]).includes(v)
  );
}

export function categoryTotal(cat: PrizeCategoryJson): number {
  return (cat.entries ?? []).reduce(
    (sum, e) => sum + (typeof e.amount_cents === "number" ? e.amount_cents : 0),
    0,
  );
}

export function totalDeclaredPrizeCents(
  prizes: PrizesJson | null | undefined,
): number {
  if (!prizes) return 0;
  const cats = (prizes.categories ?? []).reduce(
    (sum, c) => sum + categoryTotal(c),
    0,
  );
  const special = (prizes.special ?? []).reduce(
    (sum, s) => sum + (typeof s.amount_cents === "number" ? s.amount_cents : 0),
    0,
  );
  return cats + special;
}
