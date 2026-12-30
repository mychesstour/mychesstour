import { countries } from "country-data-list";
import { LOCALES, type Locale } from "@/i18n/locales";

interface Country {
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

const REGION_NAMES = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    new Intl.DisplayNames([locale], { type: "region", fallback: "none" }),
  ]),
) as Record<Locale, Intl.DisplayNames>;

const BY_CODE = new Map(ASSIGNED.map((c) => [c.alpha2, c]));

export function countryByCode(code?: string | null): Country | undefined {
  return code ? BY_CODE.get(code) : undefined;
}

export function countryName(code: string, locale: Locale): string;
export function countryName(
  code: string | null | undefined,
  locale: Locale,
): string | null;
export function countryName(
  code: string | null | undefined,
  locale: Locale,
): string | null {
  if (!code) return null;
  const country = countryByCode(code);
  if (!country) return code;
  return REGION_NAMES[locale].of(country.alpha2) ?? country.name;
}

export interface CountryOption {
  alpha2: string;
  name: string;
}

export function countryOptions(locale: Locale): CountryOption[] {
  return ASSIGNED.map(({ alpha2 }) => ({
    alpha2,
    name: countryName(alpha2, locale),
  })).sort((a, b) => a.name.localeCompare(b.name, locale));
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
