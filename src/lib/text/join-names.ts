import { DEFAULT_LOCALE, intlLocale, type Locale } from "@/i18n/locales";

export function joinNames(
  names: string[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  return new Intl.ListFormat(intlLocale(locale), {
    style: "long",
    type: "conjunction",
  }).format(names);
}
