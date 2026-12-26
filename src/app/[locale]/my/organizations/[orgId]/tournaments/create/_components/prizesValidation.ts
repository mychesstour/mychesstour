import type messages from "@/i18n/messages/en.json";
import type { PrizesData } from "../types";

type ErrorKey = keyof (typeof messages)["Wizard"]["prizes"]["errors"];

type PrizeRowErrors = Partial<{ placement: ErrorKey; amount: ErrorKey }>;
export type CategoryErrors = Partial<{
  name: ErrorKey;
  empty: ErrorKey;
  prizes: Record<string, PrizeRowErrors>;
}>;
type SpecialPrizeErrors = Partial<{ name: ErrorKey; amount: ErrorKey }>;

export type PrizesErrors = {
  categories: Record<string, CategoryErrors>;
  specialPrizes: Record<string, SpecialPrizeErrors>;
  structure?: ErrorKey;
};

function amountError(
  amount: number | "",
  hasItems: boolean,
): ErrorKey | undefined {
  if (amount === "") return hasItems ? undefined : "amountRequired";
  if (Math.round(Number(amount) * 100) <= 0) {
    return hasItems ? undefined : "amountPositive";
  }
  return undefined;
}

export function validatePrizes(data: PrizesData): PrizesErrors {
  const errors: PrizesErrors = { categories: {}, specialPrizes: {} };
  const nameCounts = new Map<string, number>();
  const nameKey = (name: string) => name.trim().toLowerCase();
  for (const name of [
    ...data.categories.map((c) => c.name),
    ...data.specialPrizes.map((s) => s.name),
    ...(data.preservedCategories ?? []).map((c) => c.name),
  ]) {
    if (name.trim()) {
      nameCounts.set(nameKey(name), (nameCounts.get(nameKey(name)) ?? 0) + 1);
    }
  }
  const duplicate = (name: string) => (nameCounts.get(nameKey(name)) ?? 0) > 1;

  for (const cat of data.categories) {
    const ce: CategoryErrors = {};
    if (!cat.name.trim()) ce.name = "categoryNameRequired";
    else if (duplicate(cat.name)) ce.name = "nameDuplicate";
    if (cat.prizes.length === 0) ce.empty = "categoryEmpty";

    const seen = new Set<number>();
    const prizeErrors: Record<string, PrizeRowErrors> = {};
    for (const row of cat.prizes) {
      const re: PrizeRowErrors = {};
      if (row.placement === "") re.placement = "placementRequired";
      else if (!Number.isInteger(row.placement) || row.placement < 1) {
        re.placement = "placementInvalid";
      } else if (seen.has(row.placement)) {
        re.placement = "placementDuplicate";
      } else {
        seen.add(row.placement);
      }
      const amount = amountError(row.amount, (row.items ?? []).length > 0);
      if (amount) re.amount = amount;
      if (Object.keys(re).length > 0) prizeErrors[row.id] = re;
    }
    if (Object.keys(prizeErrors).length > 0) ce.prizes = prizeErrors;
    if (Object.keys(ce).length > 0) errors.categories[cat.id] = ce;
  }

  for (const sp of data.specialPrizes) {
    const se: SpecialPrizeErrors = {};
    if (!sp.name.trim()) se.name = "prizeNameRequired";
    else if (duplicate(sp.name)) se.name = "nameDuplicate";
    const amount = amountError(sp.amount, (sp.items ?? []).length > 0);
    if (amount) se.amount = amount;
    if (Object.keys(se).length > 0) errors.specialPrizes[sp.id] = se;
  }

  if (
    data.specialPrizes.length > 0 &&
    !data.categories.some((cat) => cat.prizes.length > 0) &&
    !(data.preservedCategories ?? []).some((cat) =>
      cat.prizes.some((p) => p.placement !== null),
    )
  ) {
    errors.structure = "structure";
  }

  return errors;
}

export function hasPrizesErrors(errors: PrizesErrors): boolean {
  return (
    Object.keys(errors.categories).length > 0 ||
    Object.keys(errors.specialPrizes).length > 0 ||
    errors.structure !== undefined
  );
}
