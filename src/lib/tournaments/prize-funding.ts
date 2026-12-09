export const PRIZE_FUNDING_SOURCES = ["sponsor", "grant", "organizer"] as const;
export type PrizeFundingSource = (typeof PRIZE_FUNDING_SOURCES)[number];

const PRIZE_DISTRIBUTION_MODES = ["organizer", "platform"] as const;
export type PrizeDistribution = (typeof PRIZE_DISTRIBUTION_MODES)[number];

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
  distribution?: PrizeDistribution;
};

export function isPrizeFundingSource(v: unknown): v is PrizeFundingSource {
  return (
    typeof v === "string" &&
    (PRIZE_FUNDING_SOURCES as readonly string[]).includes(v)
  );
}

export function isPrizeDistribution(v: unknown): v is PrizeDistribution {
  return (
    typeof v === "string" &&
    (PRIZE_DISTRIBUTION_MODES as readonly string[]).includes(v)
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

export type FunderContact = {
  funder_name: string;
  funder_email: string;
};

export const FUNDER_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function funderKey(name: string): string {
  return name.trim().toLowerCase();
}

export interface DeclaredFunder {
  key: string;
  name: string;
  amount_cents: number;
}

export function declaredFunders(
  prizes: PrizesJson | null | undefined,
): DeclaredFunder[] {
  if (!prizes) return [];
  const byKey = new Map<string, DeclaredFunder>();
  const add = (funding: PrizeFunding | null | undefined, cents: number) => {
    const name = funding?.funder_name?.trim();
    if (!name || cents <= 0) return;
    const key = funderKey(name);
    const found = byKey.get(key);
    if (found) found.amount_cents += cents;
    else byKey.set(key, { key, name, amount_cents: cents });
  };
  for (const cat of prizes.categories ?? []) add(cat.funding, categoryTotal(cat));
  for (const sp of prizes.special ?? []) {
    add(sp.funding, typeof sp.amount_cents === "number" ? sp.amount_cents : 0);
  }
  return [...byKey.values()].filter((f) => f.amount_cents > 0);
}

export function needsPrizeFunding(prizes: PrizesJson | null | undefined): boolean {
  return prizes?.distribution === "platform" && totalDeclaredPrizeCents(prizes) > 0;
}
