import {
  createTranslator,
  type NamespaceKeys,
  type NestedKeyOf,
} from "next-intl";
import ms from "@/i18n/messages/ms.json";

type Messages = typeof ms;

export function malayTranslator<
  Namespace extends NamespaceKeys<Messages, NestedKeyOf<Messages>> = never,
>(namespace?: Namespace) {
  return createTranslator({ locale: "ms", messages: ms, namespace });
}
