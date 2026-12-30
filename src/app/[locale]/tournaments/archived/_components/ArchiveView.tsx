import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/locales";
import { formatCalendarDateRange } from "@/lib/tournaments/datetime";
import { SUPPORTED_COUNTRIES } from "@/lib/tournaments/venues";
import {
  ARCHIVE_FORMATS,
  type ArchiveFilters,
  type ArchivePage,
} from "@/lib/tournaments/archive-filters";
import { useFormatLabel } from "../../_components/useFormatLabel";

const REGIONS = SUPPORTED_COUNTRIES.flatMap((c) =>
  c.regions.map((r) => r.name),
);
const FIRST_YEAR = 2026;

function pageHref(filters: ArchiveFilters, page: number): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.state) params.set("state", filters.state);
  if (filters.format) params.set("format", filters.format);
  if (filters.year) params.set("year", String(filters.year));
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/tournaments/archived${query ? `?${query}` : ""}`;
}

export default function ArchiveView({
  filters,
  result,
  thisYear = new Date().getFullYear(),
}: {
  filters: ArchiveFilters;
  result: ArchivePage | null;
  thisYear?: number;
}) {
  const t = useTranslations("ArchivedTournaments");
  const locale = useLocale() as Locale;
  const formatLabel = useFormatLabel();
  const years = Array.from(
    { length: Math.max(1, thisYear - FIRST_YEAR + 1) },
    (_, i) => thisYear - i,
  );
  const filtered = Boolean(
    filters.q || filters.state || filters.format || filters.year,
  );

  return (
    <div className="mx-auto max-w-300 px-6 py-8 sm:px-10">
      <Link
        href="/"
        className="font-lato text-text-muted hover:text-gold-bright text-sm transition-colors"
      >
        {t("back")}
      </Link>
      <h1 className="font-cinzel text-text-primary mt-3 text-2xl font-bold tracking-wide">
        {t("heading")}
      </h1>
      <p className="font-lato text-text-muted mt-1 text-sm">{t("intro")}</p>

      <form
        method="get"
        className="mt-6 flex flex-wrap items-end gap-3"
        role="search"
      >
        <label className="font-lato text-text-muted flex min-w-56 flex-1 flex-col gap-1 text-xs">
          {t("search")}
          <input
            name="q"
            defaultValue={filters.q}
            placeholder={t("searchPlaceholder")}
            className="input"
          />
        </label>
        <label className="font-lato text-text-muted flex flex-col gap-1 text-xs">
          {t("state")}
          <select name="state" defaultValue={filters.state} className="input">
            <option value="">{t("any")}</option>
            {REGIONS.map((region) => (
              <option key={region} value={region}>
                {region}
              </option>
            ))}
          </select>
        </label>
        <label className="font-lato text-text-muted flex flex-col gap-1 text-xs">
          {t("timeControl")}
          <select name="format" defaultValue={filters.format} className="input">
            <option value="">{t("any")}</option>
            {ARCHIVE_FORMATS.map((format) => (
              <option key={format} value={format}>
                {formatLabel(format)}
              </option>
            ))}
          </select>
        </label>
        <label className="font-lato text-text-muted flex flex-col gap-1 text-xs">
          {t("year")}
          <select
            name="year"
            defaultValue={filters.year ?? ""}
            className="input"
          >
            <option value="">{t("any")}</option>
            {years.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="font-cinzel bg-gold-bright text-bg-base rounded-md px-5 py-2.5 text-xs font-bold tracking-widest uppercase transition-opacity hover:opacity-90"
        >
          {t("apply")}
        </button>
        {filtered && (
          <Link
            href="/tournaments/archived"
            className="font-lato text-text-muted hover:text-gold-bright py-2.5 text-sm transition-colors"
          >
            {t("clear")}
          </Link>
        )}
      </form>

      {!result ? (
        <p role="alert" className="font-lato text-danger mt-10 text-sm">
          {t("failed")}
        </p>
      ) : result.tournaments.length === 0 ? (
        <div className="text-text-muted px-5 py-20 text-center">
          <div className="mb-4 text-4xl opacity-30">♟</div>
          <p className="text-sm">{filtered ? t("noMatch") : t("empty")}</p>
        </div>
      ) : (
        <>
          <p className="font-lato text-text-muted mt-8 mb-3 text-xs">
            {t("count", { count: result.total })}
          </p>
          <ul className="flex flex-col gap-2">
            {result.tournaments.map((tournament) => (
              <li key={tournament.id}>
                <Link
                  href={`/tournaments/${tournament.slug}`}
                  className="card hover:border-gold-dim flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-4 transition-colors"
                >
                  <span>
                    <span className="font-lato text-text-primary block text-sm font-semibold">
                      {tournament.name}
                    </span>
                    {tournament.organization_name && (
                      <span className="font-lato text-text-muted block text-xs">
                        {t("organizedBy", {
                          name: tournament.organization_name,
                        })}
                      </span>
                    )}
                  </span>
                  <span className="font-lato text-text-muted text-xs">
                    {formatCalendarDateRange(
                      tournament.start_date,
                      tournament.end_date,
                      undefined,
                      locale,
                    )}
                    {" · "}
                    {tournament.venue.state}
                    {" · "}
                    {formatLabel(
                      (tournament.format as { type?: string } | null)?.type,
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>

          {result.pageCount > 1 && (
            <nav
              aria-label={t("pagination")}
              className="font-lato mt-6 flex items-center justify-between text-sm"
            >
              {result.page > 1 ? (
                <Link
                  href={pageHref(filters, result.page - 1)}
                  className="text-text-muted hover:text-gold-bright transition-colors"
                >
                  {t("previous")}
                </Link>
              ) : (
                <span />
              )}
              <span className="text-text-muted text-xs">
                {t("pageOf", { page: result.page, pages: result.pageCount })}
              </span>
              {result.page < result.pageCount ? (
                <Link
                  href={pageHref(filters, result.page + 1)}
                  className="text-text-muted hover:text-gold-bright transition-colors"
                >
                  {t("next")}
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
