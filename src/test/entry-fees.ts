import type { EntryFee } from "@/lib/tournaments/entry-fees";

export function feeRow(overrides: Partial<EntryFee> = {}): EntryFee {
  return {
    id: 1,
    tier: "standard",
    amount_cents: 5000,
    titles: null,
    min_rating: null,
    max_rating: null,
    min_age: null,
    max_age: null,
    nationality: null,
    early_bird_until: null,
    early_bird_discount_cents: null,
    late_from: null,
    late_fee_cents: null,
    ...overrides,
  };
}
