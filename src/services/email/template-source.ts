import type { Locale } from "@/i18n/locales";

const templates = import.meta.glob<string>("./templates/*/*.html", {
  query: "?raw",
  import: "default",
  eager: true,
});

export function loadTemplate(name: string, locale: Locale): string {
  const html = templates[`./templates/${locale}/${name}`];
  if (html === undefined) {
    throw new Error(`Unknown email template: ${locale}/${name}`);
  }
  return html;
}
