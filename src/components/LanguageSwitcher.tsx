"use client";

import { useLocale, useTranslations } from "next-intl";
import { getPathname, Link, usePathname } from "@/i18n/navigation";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/i18n/locales";
import { useAuthStore } from "@/stores/auth-store";

const SHORT_NAMES: Readonly<Record<Locale, string>> = { en: "EN", ms: "BM" };

function saveLocale(locale: Locale) {
  void fetch("/api/v1/me/locale", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locale }),
    keepalive: true,
  }).catch(() => undefined);
}

export function LanguageSwitcher({
  variant = "full",
  className = "",
}: {
  variant?: "full" | "compact";
  className?: string;
}) {
  const t = useTranslations("LanguageSwitcher");
  const current = useLocale();
  const pathname = usePathname();
  const signedIn = useAuthStore((s) => s.user !== null);

  function switchTo(event: React.MouseEvent, locale: Locale) {
    if (signedIn) saveLocale(locale);
    const { search, hash } = window.location;
    if (!search && !hash) return;
    event.preventDefault();
    const target = new URL(
      `${getPathname({ href: pathname, locale })}${search}${hash}`,
      window.location.origin,
    );
    window.location.assign(target.href);
  }

  return (
    <nav
      aria-label={t("label")}
      className={`flex items-center gap-2 ${className}`}
    >
      {LOCALES.map((locale, i) => (
        <span key={locale} className="flex items-center gap-2">
          {i > 0 && (
            <span aria-hidden className="text-text-muted">
              |
            </span>
          )}
          {locale === current ? (
            <span
              aria-current="true"
              lang={locale}
              title={LOCALE_NAMES[locale]}
              className="text-gold-bright font-lato text-sm"
            >
              {variant === "compact"
                ? SHORT_NAMES[locale]
                : LOCALE_NAMES[locale]}
            </span>
          ) : (
            <Link
              href={pathname}
              locale={locale}
              lang={locale}
              hrefLang={locale}
              title={LOCALE_NAMES[locale]}
              onClick={(event) => switchTo(event, locale)}
              className="footer-link font-lato text-sm"
            >
              {variant === "compact"
                ? SHORT_NAMES[locale]
                : LOCALE_NAMES[locale]}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}
