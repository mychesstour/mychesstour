import type { GetRequestConfigParams, RequestConfig } from "next-intl/server";
import { DEFAULT_LOCALE, isLocale, type Locale } from "./locales";
import en from "./messages/en.json";
import ms from "./messages/ms.json";

const MESSAGES = { en, ms } satisfies Record<Locale, typeof en>;

export default async function requestConfig({
  requestLocale,
}: GetRequestConfigParams): Promise<RequestConfig> {
  const requested = await requestLocale;
  const locale = isLocale(requested) ? requested : DEFAULT_LOCALE;
  return { locale, messages: MESSAGES[locale] };
}
