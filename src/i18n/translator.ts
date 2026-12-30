import { createTranslator } from "next-intl";
import type { Locale } from "./locales";
import { MESSAGES } from "./messages";

export function translatorFor(locale: Locale) {
  return createTranslator({ locale, messages: MESSAGES[locale] });
}

export function orgApplyTranslator(locale: Locale) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: "OrgApply",
  });
}
