import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { AppShell } from "@/app/components/AppShell";
import { isLocale, LOCALES } from "@/i18n/locales";
import { isPreLaunch } from "@/lib/pre-launch";
import { isIndexableDeploy, NOINDEX } from "@/lib/seo/indexing";

const SITE_NAME = "MY Chess Tour";

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({
    locale: isLocale(locale) ? locale : "en",
    namespace: "Metadata",
  });
  const headersList = await headers();
  const host = headersList.get("host") || "";

  const indexable = isIndexableDeploy(host);
  const preLaunch = isPreLaunch();
  const title = preLaunch ? t("comingSoonTitle") : SITE_NAME;
  const description = preLaunch
    ? t("comingSoonDescription")
    : t("siteDescription");

  return {
    title: {
      default: title,
      template: "%s | MY Chess Tour",
    },
    applicationName: SITE_NAME,
    description,
    robots: indexable ? { index: true, follow: true } : NOINDEX,
    icons: {
      icon: "/mct-logo-square-light.svg",
    },
    openGraph: {
      title,
      description,
      type: "website",
      siteName: SITE_NAME,
      locale: locale === "ms" ? "ms_MY" : "en_MY",
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);

  return (
    <AppShell locale={locale} withFooter>
      {children}
    </AppShell>
  );
}
