import { DEFAULT_LOCALE, type Locale } from "./locales";
import { localizePath } from "./paths";

export function siteOrigin(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export function pageUrl(path: string, locale: Locale = DEFAULT_LOCALE): string {
  return `${siteOrigin()}${localizePath(path, locale)}`;
}
