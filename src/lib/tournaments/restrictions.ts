import { normalizeCountryCode } from "@/lib/reference/countries";

type RestrictionInput = {
  type: string;
  value?: string;
  min?: number | null;
  max?: number | null;
};

type NormalizedRestrictions =
  | { ok: true; restrictions: RestrictionInput[] | null }
  | { ok: false };

export function normalizeRestrictions(raw: unknown): NormalizedRestrictions {
  if (!Array.isArray(raw)) return { ok: true, restrictions: null };
  const restrictions: RestrictionInput[] = [];
  for (const item of raw as RestrictionInput[]) {
    if (item?.type !== "nationality") {
      restrictions.push(item);
      continue;
    }
    const code = normalizeCountryCode(item.value);
    if (!code) return { ok: false };
    restrictions.push({ ...item, value: code });
  }
  return { ok: true, restrictions };
}
