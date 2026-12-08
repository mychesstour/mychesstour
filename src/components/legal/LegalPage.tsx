import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { currentLocale } from "@/i18n/server";
import {
  ORGANIZER_AGREEMENT_VERSION,
  TERMS_VERSION,
  formatLegalVersion,
} from "@/lib/reference/legal";
import LegalContent, { type LegalDocument } from "./LegalContent";

export async function legalMetadata(
  document: LegalDocument,
): Promise<Metadata> {
  const t = await getTranslations("Legal");
  return {
    title: t(`${document}.title`),
    description: t(`${document}.description`),
  };
}

export default async function LegalPage({
  document,
}: {
  document: LegalDocument;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("Legal"),
    currentLocale(),
  ]);
  const subheading =
    document === "organizerAgreement"
      ? t("agreementVersion", {
          version: ORGANIZER_AGREEMENT_VERSION,
          date: formatLegalVersion(ORGANIZER_AGREEMENT_VERSION, locale),
        })
      : t("effectiveDate", {
          date: formatLegalVersion(TERMS_VERSION, locale),
        });

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-3xl px-6 py-16">
        <div className="card card--featured p-8">
          <div className="mb-8 text-center">
            <span className="auth-logo">MY Chess Tour</span>
            <h1 className="auth-heading">{t(`${document}.title`)}</h1>
            <p className="auth-subheading">{subheading}</p>
            <hr className="divider-gold" />
          </div>
          <LegalContent document={document} locale={locale} variant="page" />
        </div>
      </main>
    </div>
  );
}
