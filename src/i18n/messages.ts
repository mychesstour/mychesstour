import type { Locale } from "./locales";
import en from "./messages/en.json";
import ms from "./messages/ms.json";

export const MESSAGES = { en, ms } satisfies Record<Locale, typeof en>;
