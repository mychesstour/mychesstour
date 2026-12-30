import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import {
  FacebookIcon,
  InstagramIcon,
  LinkedInIcon,
} from "@/app/components/Icons";
import { COMPANY_NAME } from "@/lib/brand";
import { isReleaseVersion } from "@/lib/changelog";

function releaseLabel(): { text: string; href: string } | null {
  const version = process.env.APP_VERSION;
  if (!version) return null;
  const commit = process.env.APP_COMMIT;
  const showCommit =
    commit && process.env.NEXT_PUBLIC_ENVIRONMENT !== "production";
  return {
    text: showCommit ? `${version} · ${commit}` : version,
    href: isReleaseVersion(version) ? `/changelogs#${version}` : "/changelogs",
  };
}

const FIRST_YEAR = 2026;

function copyrightYears(): string {
  const year = new Date().getFullYear();
  return year > FIRST_YEAR ? `${FIRST_YEAR}-${year}` : String(FIRST_YEAR);
}

export default function Footer() {
  const t = useTranslations("Footer");
  const release = releaseLabel();

  return (
    <footer className="bg-bg-sunken border-border border-t-2 [body:has([data-no-footer])_&]:hidden">
      <div className="mx-auto max-w-300 px-6 py-8">
        <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
          <div className="flex flex-col">
            <span className="text--brand">MY Chess Tour</span>
            <p className="text--meta mt-0.5">{t("tagline")}</p>
            <div className="text--meta mt-1 leading-snug italic">
              <p>
                {t("copyright", {
                  year: copyrightYears(),
                  company: COMPANY_NAME,
                })}
              </p>
              <p>{t("registrationNumber", { number: "202603137384" })}</p>
            </div>
            <p className="text--meta mt-1 flex flex-wrap gap-x-3">
              {release && (
                <>
                  <Link
                    href={release.href}
                    className="hover:text-gold-bright transition-colors"
                    aria-label={t("versionLabel", { version: release.text })}
                  >
                    {release.text}
                  </Link>
                  <span aria-hidden="true">|</span>
                </>
              )}
              <Link
                href="/changelogs"
                className="hover:text-gold-bright transition-colors"
              >
                {t("fullChangelog")}
              </Link>
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <h3>{t("legal")}</h3>
            <nav
              aria-label={t("legalNavigation")}
              className="flex flex-col gap-2"
            >
              <Link href="/terms" className="footer-link">
                {t("terms")}
              </Link>
              <Link href="/privacy" className="footer-link">
                {t("privacy")}
              </Link>
              <Link href="/organizer-agreement" className="footer-link">
                {t("organizerAgreement")}
              </Link>
            </nav>
          </div>

          <div className="flex flex-col gap-3">
            <h3>{t("followUs")}</h3>
            <div className="flex flex-col gap-2">
              <a
                href="https://www.facebook.com/mychesstour"
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link flex items-center gap-2"
                aria-label="Facebook"
              >
                <FacebookIcon />
                Facebook
              </a>
              <a
                href="https://www.instagram.com/mychesstour_official"
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link flex items-center gap-2"
                aria-label="Instagram"
              >
                <InstagramIcon />
                Instagram
              </a>
              <a
                href="https://linkedin.com/company/mychesstour"
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link flex items-center gap-2"
                aria-label="LinkedIn"
              >
                <LinkedInIcon />
                LinkedIn
              </a>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
