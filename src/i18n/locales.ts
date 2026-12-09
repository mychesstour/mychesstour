export const LOCALES = ["en", "ms"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

export const LOCALE_COOKIE = "NEXT_LOCALE";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  en: "English",
  ms: "Bahasa Malaysia",
};

const INTL_LOCALES: Readonly<Record<Locale, string>> = {
  en: "en-MY",
  ms: "ms-MY",
};

export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === "string" && (LOCALES as readonly string[]).includes(value)
  );
}

export function intlLocale(locale: Locale): string {
  return INTL_LOCALES[locale];
}
