import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { Link } from "@/i18n/navigation";
import { currentLocale, localePath } from "@/i18n/server";
import {
  currentLegalVersion,
  formatLegalVersion,
  legalPath,
  legalVersionPeriod,
  supersededLegalVersions,
} from "@/lib/reference/legal";
import { NOINDEX } from "@/lib/seo/indexing";
import LegalContent, { type LegalDocument } from "./LegalContent";
import { legalBody } from "./versions";

export async function legalMetadata(
  document: LegalDocument,
  version?: string,
): Promise<Metadata> {
  const t = await getTranslations("Legal");
  const title = t(`${document}.title`);
  const description = t(`${document}.description`);
  if (version === undefined) return { title, description };
  return {
    title: t("versionTitle", { title, version }),
    description,
    robots: NOINDEX,
  };
}

export default async function LegalPage({
  document,
  version,
}: {
  document: LegalDocument;
  version?: string;
}) {
  const current = currentLegalVersion(document);
  const shown = version ?? current;
  const period = legalVersionPeriod(document, shown);
  if (!period || !legalBody(document, shown)) notFound();
  if (version === current) redirect(await localePath(legalPath(document)));

  const [t, locale] = await Promise.all([
    getTranslations("Legal"),
    currentLocale(),
  ]);
  const subheading =
    document === "organizerAgreement"
      ? t("agreementVersion", {
          version: shown,
          date: formatLegalVersion(shown, locale),
        })
      : t("effectiveDate", { date: formatLegalVersion(shown, locale) });
  const previous =
    version === undefined ? supersededLegalVersions(document) : [];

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
          {period.until && (
            <p
              role="note"
              className="border-warning/40 bg-warning/10 font-lato text-text-primary mb-8 rounded-md border p-4 text-sm"
            >
              {t.rich("superseded", {
                from: formatLegalVersion(period.from, locale),
                until: formatLegalVersion(period.until, locale),
                link: (chunks) => (
                  <Link
                    href={legalPath(document)}
                    className="modal-trigger-link"
                  >
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          )}
          <LegalContent
            document={document}
            locale={locale}
            variant="page"
            version={shown}
          />
          {previous.length > 0 && (
            <nav aria-labelledby="previous-versions" className="mt-10">
              <h2
                id="previous-versions"
                className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide"
              >
                {t("previousVersions")}
              </h2>
              <ul className="font-lato space-y-1 text-sm">
                {previous.map((entry) => (
                  <li key={entry.version}>
                    <Link
                      href={legalPath(document, entry.version)}
                      className="modal-trigger-link"
                    >
                      {t("versionPeriod", {
                        version: entry.version,
                        from: formatLegalVersion(entry.from, locale),
                        until: formatLegalVersion(entry.until, locale),
                      })}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>
      </main>
    </div>
  );
}
