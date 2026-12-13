import { countries } from "country-data-list";

export interface Country {
  alpha2: string;
  alpha3: string;
  name: string;
  emoji?: string;
  countryCallingCodes?: string[];
  currencies?: string[];
  ioc?: string;
  languages?: string[];
  status?: string;
}

const ASSIGNED: Country[] = (countries.all as Country[]).filter(
  (c) => c.status === "assigned" && c.alpha2 && c.name,
);

const BY_CODE = new Map(ASSIGNED.map((c) => [c.alpha2, c]));

export function countryByCode(code?: string | null): Country | undefined {
  return code ? BY_CODE.get(code) : undefined;
}

export function countryName(code: string): string;
export function countryName(code?: string | null): string | null;
export function countryName(code?: string | null): string | null {
  if (!code) return null;
  return countryByCode(code)?.name ?? code;
}

export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return BY_CODE.has(code) ? code : null;
}

export function nationalityMatches(
  required: string,
  playerNationality?: string | null,
): boolean {
  return !!playerNationality && required === playerNationality;
}
