import { errorText } from "@/i18n/api-locale";
import {
  categoryTotal,
  isPrizeFundingSource,
  type PrizeFunding,
  type PrizesJson,
} from "./prize-funding";

export function validatePrizeStructure(
  prizes: PrizesJson | null | undefined,
): string[] {
  if (!prizes) return [];
  if ((prizes.special ?? []).length === 0) return [];

  const hasFilledCategory = (prizes.categories ?? []).some(
    (cat) => (cat.entries ?? []).length > 0,
  );
  if (hasFilledCategory) return [];

  return [errorText("prizeStructure")];
}

function fundingErrorsFor(
  label: string,
  funding: PrizeFunding | null | undefined,
): string[] {
  if (!funding || !isPrizeFundingSource(funding.source)) {
    return [errorText("fundingSourceRequired", { label })];
  }
  if (!funding.funder_name?.trim()) {
    return [errorText("funderRequired", { label })];
  }
  return [];
}

export function validatePrizeFunding(
  prizes: PrizesJson | null | undefined,
): string[] {
  if (!prizes) return [];

  const errors: string[] = [];

  for (const cat of prizes.categories ?? []) {
    if (categoryTotal(cat) <= 0) continue;
    errors.push(
      ...fundingErrorsFor(
        cat.name?.trim() || errorText("prizeCategoryFallback"),
        cat.funding,
      ),
    );
  }

  for (const sp of prizes.special ?? []) {
    if (!sp.amount_cents || sp.amount_cents <= 0) continue;
    errors.push(
      ...fundingErrorsFor(
        sp.name?.trim() || errorText("specialPrizeFallback"),
        sp.funding,
      ),
    );
  }

  return errors;
}
