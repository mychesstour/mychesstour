import type { GetRequestConfigParams, RequestConfig } from "next-intl/server";
import { DEFAULT_LOCALE, isLocale } from "./locales";
import { MESSAGES } from "./messages";

export default async function requestConfig({
  requestLocale,
}: GetRequestConfigParams): Promise<RequestConfig> {
  const requested = await requestLocale;
  const locale = isLocale(requested) ? requested : DEFAULT_LOCALE;
  return { locale, messages: MESSAGES[locale] };
}
