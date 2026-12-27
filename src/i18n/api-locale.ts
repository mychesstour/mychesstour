import { AsyncLocalStorage } from "node:async_hooks";
import type { TranslationValues } from "next-intl";
import { DEFAULT_LOCALE, type Locale } from "./locales";
import type messages from "./messages/en.json";
import {
  lockReasonKey,
  refusalKey,
  type EditableField,
  type EditStage,
} from "@/lib/tournaments/edit-policy";
import { requestLocale } from "./request-locale";
import { translatorFor } from "./translator";

export type ErrorKey = keyof (typeof messages)["Errors"];

const scope = new AsyncLocalStorage<Locale>();

export function withRequestLocale<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args: A) => {
    const [request] = args;
    const locale =
      request instanceof Request ? requestLocale(request) : DEFAULT_LOCALE;
    return scope.run(locale, () => handler(...args));
  };
}

export function apiLocale(): Locale {
  return scope.getStore() ?? DEFAULT_LOCALE;
}

export function errorText(key: ErrorKey, values?: TranslationValues): string {
  return translatorFor(apiLocale())(`Errors.${key}`, values);
}

export function refusalMessage(
  stage: EditStage,
  refused: readonly EditableField[],
): string {
  const key = refusalKey(stage, refused);
  return key ? errorText(key) : "";
}

export function lockMessage(stage: EditStage): string {
  const key = lockReasonKey(stage);
  return key ? errorText(key) : "";
}
