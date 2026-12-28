import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import {
  ORGANIZER_TOURNAMENT_STATUSES,
  organizerListQuery,
  type OrganizerListFilters,
  type OrganizerTournamentPage,
} from "@/lib/tournaments/organizer-list";
import TournamentTable from "../../_components/TournamentTable";

export default function TournamentListView({
  orgId,
  filters,
  result,
}: {
  orgId: string;
  filters: OrganizerListFilters;
  result: OrganizerTournamentPage | null;
}) {
  const t = useTranslations("OrgTournaments");
  const tStatus = useTranslations("OrgTournamentStatus");
  const tPagination = useTranslations("Pagination");
  const orgPath = `/my/organizations/${orgId}`;
  const listPath = `${orgPath}/tournaments`;
  const filtered = Boolean(filters.q || filters.status);
  const pageLink = (page: number, label: string) => (
    <Link
      href={`${listPath}${organizerListQuery({ ...filters, page })}`}
      className="text-text-muted hover:text-gold-bright transition-colors"
    >
      {label}
    </Link>
  );

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <Link
        href={orgPath}
        className="font-lato text-text-muted hover:text-text-secondary mb-3 inline-flex text-xs transition-colors duration-150"
      >
        {t("back")}
      </Link>
      <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
        {t("heading")}
      </h1>
      {result && (
        <p className="font-lato text-text-muted mt-1 text-sm">
          {result.organization.name}
        </p>
      )}

      <form
        key={`${filters.q}|${filters.status}`}
        method="get"
        role="search"
        className="mt-6 mb-6 flex flex-wrap items-end gap-3"
      >
        <label className="font-lato text-text-muted flex min-w-56 flex-1 flex-col gap-1 text-xs">
          {t("search")}
          <input
            name="q"
            defaultValue={filters.q}
            maxLength={100}
            className="input"
          />
        </label>
        <label className="font-lato text-text-muted flex flex-col gap-1 text-xs">
          {t("status")}
          <select name="status" defaultValue={filters.status} className="input">
            <option value="">{t("any")}</option>
            {ORGANIZER_TOURNAMENT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {tStatus(status)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="font-cinzel bg-gold-bright text-bg-base cursor-pointer rounded-md px-5 py-2.5 text-xs font-bold tracking-widest uppercase transition-opacity hover:opacity-90"
        >
          {t("apply")}
        </button>
        {filtered && (
          <Link
            href={listPath}
            className="font-lato text-text-muted hover:text-gold-bright py-2.5 text-sm transition-colors"
          >
            {t("clear")}
          </Link>
        )}
      </form>

      {!result ? (
        <p role="alert" className="font-lato text-danger text-sm">
          {t("failed")}
        </p>
      ) : result.tournaments.length === 0 ? (
        <p className="card font-lato text-text-muted px-5 py-12 text-center text-sm">
          {filtered ? t("noMatch") : t("empty")}
        </p>
      ) : (
        <>
          <p className="font-lato text-text-muted mb-3 text-xs">
            {t("count", { count: result.total })}
          </p>
          <TournamentTable tournaments={result.tournaments} orgId={orgId} />
          {result.pageCount > 1 && (
            <nav
              aria-label={t("pagination")}
              className="font-lato mt-6 flex items-center justify-between text-sm"
            >
              {result.page > 1 ? (
                pageLink(result.page - 1, tPagination("previous"))
              ) : (
                <span />
              )}
              <span className="text-text-muted text-xs">
                {tPagination("pageOf", {
                  page: result.page,
                  count: result.pageCount,
                })}
              </span>
              {result.page < result.pageCount ? (
                pageLink(result.page + 1, tPagination("next"))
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
