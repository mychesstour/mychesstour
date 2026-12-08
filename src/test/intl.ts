import { createTranslator } from "next-intl";
import ms from "@/i18n/messages/ms.json";

export function malayTranslator(namespace?: string) {
  return createTranslator({
    locale: "ms",
    messages: ms,
    namespace: namespace as never,
  });
}
