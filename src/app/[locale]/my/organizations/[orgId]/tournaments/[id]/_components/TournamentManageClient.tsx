"use client";

import { Link } from "@/i18n/navigation";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { TIER_TYPES } from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/entryFees";
import TournamentActions from "./TournamentActions";
import ManageSchedule from "./ManageSchedule";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import type { ManageReschedule } from "@/services/reschedules/manage";
import {
  canEditAnything,
  resolveEditStage,
} from "@/lib/tournaments/edit-policy";
import {
  formatCalendarDate,
  formatCalendarDateRange,
  formatInstantDate,
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import type { RefundState } from "@/lib/refunds/state";
import { formatRinggit } from "@/services/payouts/format";
import type { PrizeCategoryRow } from "@/lib/tournaments/prizes";
import WinnersPanel from "./WinnersPanel";
import {
  lastExportDay,
  prizeOptions,
  resultsWindow,
} from "@/lib/tournaments/winners";
import { formatRate } from "@/lib/commission/rate";

type TournamentStatus =
  | "draft"
  | "published"
  | "ongoing"
  | "completed"
  | "cancelled";

interface Venue {
  name: string | null;
  state: string | null;
  address?: string | null;
}

interface Format {
  type?: string;
  system?: string;
  rounds?: number;
}

interface Tournament {
  id: string;
  name: string;
  status: TournamentStatus;
  start_date: string | null;
  end_date: string | null;
  timezone: string;
  registration_deadline: string | null;
  registration_closed_at: string | null;
  venue: Venue;
  format: Format | null;
  max_participants: number | null;
  commission_rate?: number | null;
  commission_min_cents?: number | null;
  organization?: { id: string | null; name: string | null };
  /** The declared prizes. */
  prizes?: PrizeCategoryRow[];
  schedule?: ScheduleItem[];
}

interface Stats {
  total: number;
  confirmed: number;
  pending: number;
}

interface Participant {
  index: number;
  id: string;
  player_id: string | null;
  name: string;
  is_oku: boolean;
  fide_id: number | null;
  fide_rating_verified: boolean;
  rating: number | null;
  national_rating_id: number | null;
  national_rating_verified: boolean;
  tier: string;
  status: string;
  charged_back: boolean;
  registered_at: string;
}

interface Refund {
  id: number;
  player_name: string;
  amount_cents: number;
  state: RefundState;
  paid_twice: boolean;
  note: string | null;
  created_at: string;
  processed_at: string | null;
}

interface Chargeback {
  id: number;
  player_names: string[];
  amount_cents: number;
  status: "open" | "reversed" | "lost";
  opened_at: string;
  shortfall_cents: number;
}

const CHARGEBACK_STATE_CLASS: Record<Chargeback["status"], string> = {
  open: "bg-danger/15 text-danger border border-danger/20",
  lost: "bg-bg-base text-text-muted border border-border",
  reversed: "bg-success/15 text-success border border-success/20",
};

interface Props {
  orgId: string;
  tournament: Tournament;
  stats: Stats;
  participants: Participant[];
  cancellationPending: boolean;
  canCancel?: boolean;
  reschedule?: ManageReschedule | null;
  hasPaidRegistration?: boolean;
  /** null when the viewer can't see refunds (no refund.manage). */
  refunds?: Refund[] | null;
  chargebacks?: Chargeback[] | null;
  /**
   * Who is looking. "admin" is the platform admin's read-only view: same
   * details and roster, but no organizer actions (edit, publish, close
   * registration, cancel) — those belong to the organization.
   */
  viewer?: "organizer" | "admin";
}

const STATUS_CLASS: Record<TournamentStatus, string> = {
  draft: "bg-bg-raised text-text-muted border border-border",
  published: "bg-success/10 text-success border border-success/20",
  ongoing: "bg-warning/15 text-warning border border-warning/20",
  completed: "bg-bg-raised text-text-muted border border-border",
  cancelled: "bg-danger/15 text-danger border border-danger/20",
};

const NOT_ELIGIBLE_CLASS =
  "bg-danger/15 text-danger border border-danger/20 whitespace-nowrap";

const REG_STATUSES = ["confirmed", "pending_payment"] as const;
type RegStatus = (typeof REG_STATUSES)[number];

const REG_STATUS_CLASS: Record<RegStatus, string> = {
  confirmed: "bg-success/10 text-success border border-success/20",
  pending_payment: "bg-warning/15 text-warning border border-warning/20",
};

function isOneOf<T extends string>(
  values: readonly T[],
  value: string,
): value is T {
  return (values as readonly string[]).includes(value);
}

const REFUND_STATE_CLASS: Record<RefundState, string> = {
  refunded: "bg-success/10 text-success border border-success/20",
  processing: "bg-warning/15 text-warning border border-warning/20",
  failed: "bg-danger/15 text-danger border border-danger/20",
};

const EXPORT_LINK_CLASS =
  "font-cinzel text-gold-bright border-gold-bright/40 hover:border-gold-bright hover:bg-int-gold-bg inline-flex shrink-0 cursor-pointer items-center rounded-md border bg-transparent px-3 py-2 text-xs font-bold tracking-widest uppercase transition duration-150";

function toTitleCase(str: string): string {
  return str.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// Refunds to this tournament's players (a cancellation, a date change, an entry
// paid for twice or part of a fee). Explains why the tournament's revenue, and so its
// payout, dropped (#511).
function RefundsSection({
  refunds,
  timeZone,
}: {
  refunds: Refund[];
  timeZone: string;
}) {
  const t = useTranslations("OrgManage");
  const locale = useLocale() as Locale;
  const totals = { refunded: 0, processing: 0, failed: 0 };
  for (const r of refunds) totals[r.state] += r.amount_cents;

  const summary = (["refunded", "processing", "failed"] as const)
    .filter((state) => totals[state] > 0)
    .map((state) =>
      t(`refundTotal.${state}`, {
        amount: formatRinggit(totals[state], locale),
      }),
    )
    .join(" · ");

  return (
    <div className="mb-8">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        {t("refunds", { count: refunds.length })}
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        {t("refundsExplain", { summary })}
        {totals.failed > 0 && ` ${t("refundsFailed")}`}
      </p>
      <div className="card overflow-hidden overflow-x-auto">
        <table className="w-full min-w-120 border-collapse">
          <thead>
            <tr className="border-border bg-bg-raised border-b">
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.player")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-right text-xs font-semibold tracking-widest uppercase">
                {t("columns.amount")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.status")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.date")}
              </th>
            </tr>
          </thead>
          <tbody>
            {refunds.map((r) => {
              return (
                <tr
                  key={r.id}
                  className="border-border border-b last:border-b-0"
                >
                  <td className="font-lato text-text-primary px-4 py-3 text-sm font-semibold">
                    {r.player_name}
                    {r.paid_twice && (
                      <span className="text-text-muted block text-xs font-normal">
                        {t("refundPaidTwice")}
                      </span>
                    )}
                    {r.note && (
                      <span className="text-text-muted block text-xs font-normal">
                        {t("refundPartOfFee", { note: r.note })}
                      </span>
                    )}
                  </td>
                  <td className="font-lato text-text-secondary px-4 py-3 text-right text-sm whitespace-nowrap">
                    {formatRinggit(r.amount_cents, locale)}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-cinzel rounded-md px-2 py-0.5 text-xs font-bold tracking-widest uppercase ${REFUND_STATE_CLASS[r.state]}`}
                    >
                      {t(`refundState.${r.state}`)}
                    </span>
                  </td>
                  <td className="font-lato text-text-secondary px-4 py-3 text-sm whitespace-nowrap">
                    {formatInstantDate(
                      r.processed_at ?? r.created_at,
                      timeZone,
                      {
                        withZone: false,
                        locale,
                      },
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ChargebacksSection({
  chargebacks,
  timeZone,
}: {
  chargebacks: Chargeback[];
  timeZone: string;
}) {
  const t = useTranslations("OrgManage");
  const locale = useLocale() as Locale;
  const shortfall = Math.max(...chargebacks.map((c) => c.shortfall_cents));

  return (
    <div className="mb-8">
      <h2 className="font-cinzel text-text-primary mb-1 text-base font-bold tracking-wide">
        {t("chargebacks", { count: chargebacks.length })}
      </h2>
      <p className="font-lato text-text-muted mb-3 text-xs">
        {t("chargebacksExplain")}
      </p>
      {shortfall > 0 && (
        <p role="status" className="font-lato text-danger mb-3 text-xs">
          {t("chargebacksShortfall", {
            amount: formatRinggit(shortfall, locale),
          })}
        </p>
      )}
      <div className="card overflow-hidden overflow-x-auto">
        <table className="w-full min-w-120 border-collapse">
          <thead>
            <tr className="border-border bg-bg-raised border-b">
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.player")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-right text-xs font-semibold tracking-widest uppercase">
                {t("columns.amount")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.status")}
              </th>
              <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                {t("columns.date")}
              </th>
            </tr>
          </thead>
          <tbody>
            {chargebacks.map((c) => (
              <tr key={c.id} className="border-border border-b last:border-b-0">
                <td className="font-lato text-text-primary px-4 py-3 text-sm font-semibold">
                  {c.player_names.join(", ")}
                </td>
                <td className="font-lato text-text-secondary px-4 py-3 text-right text-sm whitespace-nowrap">
                  {formatRinggit(c.amount_cents, locale)}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`font-cinzel rounded-md px-2 py-0.5 text-xs font-bold tracking-widest uppercase ${CHARGEBACK_STATE_CLASS[c.status]}`}
                  >
                    {t(`chargebackState.${c.status}`)}
                  </span>
                </td>
                <td className="font-lato text-text-secondary px-4 py-3 text-sm whitespace-nowrap">
                  {formatInstantDate(c.opened_at, timeZone, {
                    withZone: false,
                    locale,
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  note,
}: {
  label: string;
  value: string | number;
  note?: string;
}) {
  return (
    <div className="card flex flex-col gap-1 px-5 py-4">
      <p className="font-lato text-text-muted text-xs tracking-widest uppercase">
        {label}
      </p>
      <p className="font-cinzel text-text-primary text-2xl font-bold">
        {value}
      </p>
      {note && <p className="font-lato text-text-muted text-xs">{note}</p>}
    </div>
  );
}

export default function TournamentManageClient({
  orgId,
  tournament,
  stats,
  participants,
  cancellationPending,
  canCancel = false,
  reschedule = null,
  hasPaidRegistration = false,
  refunds = null,
  chargebacks = null,
  viewer = "organizer",
}: Props) {
  const isAdminView = viewer === "admin";
  const t = useTranslations("OrgManage");
  const tStatus = useTranslations("OrgTournamentStatus");
  const tWizard = useTranslations("Wizard");
  const tChess = useTranslations("Chess");
  const locale = useLocale() as Locale;
  const [search, setSearch] = useState("");
  const status: TournamentStatus =
    tournament.status in STATUS_CLASS ? tournament.status : "draft";
  const feeTierLabel = (tier: string) =>
    tier === "standard"
      ? tChess("standardFee")
      : isOneOf(TIER_TYPES, tier)
        ? tWizard(`tierTypes.${tier}`)
        : toTitleCase(tier);
  // Offered while the edit policy leaves anything editable: up to the start
  // date, never once cancelled. From the start date the PATCH route refuses every field, so offering the button would
  // just walk the organizer into a 409. "ongoing" and "completed" are
  // date-derived and never stored, so the status column alone can't answer
  // this; resolve today in the venue's own timezone, exactly as the server
  // does. Whether anyone has paid only decides WHICH fields are editable, so
  // it doesn't matter here.
  const isEditable =
    !isAdminView &&
    canEditAnything(
      resolveEditStage({
        status: tournament.status,
        startDate: tournament.start_date,
        endDate: tournament.end_date,
        today: getTodayInTimeZone(tournament.timezone),
        hasPaidRegistration: false,
      }),
    );

  const results = tournament.end_date
    ? resultsWindow(
        tournament.end_date,
        getTodayInTimeZone(tournament.timezone),
      )
    : null;
  const showWinners =
    !isAdminView &&
    tournament.status === "published" &&
    prizeOptions(tournament.prizes).length > 0;

  // The whole roster, whatever the search box holds: it seeds pairing software.
  const exportUrl = `/api/v1/organizations/${orgId}/tournaments/${tournament.id}/participants/export`;

  const notEligible = participants.filter((p) => p.charged_back).length;

  const filtered = participants.filter(
    (p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.fide_id?.toString() ?? "").includes(search),
  );

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      {/* Back link */}
      <div className="mb-4">
        <Link
          href={
            isAdminView ? "/admin/tournaments" : `/my/organizations/${orgId}`
          }
          className="font-lato text-text-muted hover:text-text-primary text-sm transition-colors"
        >
          {isAdminView ? t("backAdmin") : t("back")}
        </Link>
      </div>

      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
            {tournament.name}
          </h1>
          <p className="font-lato text-text-muted mt-1 text-sm">
            {tournament.start_date && tournament.end_date
              ? formatCalendarDateRange(
                  tournament.start_date,
                  tournament.end_date,
                  tournament.timezone,
                  locale,
                )
              : t("datesNotSet")}
            {" · "}
            {[tournament.venue.name, tournament.venue.state]
              .filter(Boolean)
              .join(", ")}
            {" · "}
            <span
              className={`font-cinzel rounded-md px-2 py-0.5 text-xs font-bold tracking-widest uppercase ${STATUS_CLASS[status]}`}
            >
              {tStatus(status)}
            </span>
          </p>
          {isAdminView && tournament.organization?.name && (
            <p className="font-lato text-text-muted mt-1 text-sm">
              {t("organizedBy", { name: tournament.organization.name })}
            </p>
          )}
        </div>
        {isEditable && (
          <Link
            href={`/my/organizations/${orgId}/tournaments/${tournament.id}/edit`}
            className="font-cinzel text-gold-bright border-gold-bright/40 hover:border-gold-bright hover:bg-int-gold-bg inline-flex shrink-0 cursor-pointer items-center rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-150"
          >
            {t("edit")}
          </Link>
        )}
      </div>

      {/* Stats */}
      <div
        className={`mb-8 grid grid-cols-2 gap-3 ${
          typeof tournament.commission_rate === "number"
            ? "sm:grid-cols-4"
            : "sm:grid-cols-3"
        }`}
      >
        <StatCard
          label={t("stats.registered")}
          value={stats.total}
          note={
            tournament.max_participants === null
              ? t("stats.noCapacityLimit")
              : t("stats.capacity", { count: tournament.max_participants })
          }
        />
        <StatCard
          label={t("stats.confirmed")}
          value={stats.confirmed}
          note={t("stats.paid")}
        />
        <StatCard
          label={t("stats.pending")}
          value={stats.pending}
          note={t("stats.awaitingPayment")}
        />
        {typeof tournament.commission_rate === "number" && (
          <StatCard
            label={t("stats.commission")}
            value={
              tournament.commission_min_cents
                ? tWizard("commission.withMinimum", {
                    rate: formatRate(tournament.commission_rate),
                    min: formatRinggit(tournament.commission_min_cents, locale),
                  })
                : formatRate(tournament.commission_rate)
            }
            note={t("stats.fixedWhenPublished")}
          />
        )}
      </div>

      {showWinners && results && results.state !== "not_finished" && (
        <WinnersPanel
          orgId={orgId}
          tournamentId={tournament.id}
          prizes={tournament.prizes ?? []}
          participants={participants}
          results={results}
        />
      )}

      <ManageSchedule
        items={tournament.schedule ?? []}
        startDate={tournament.start_date}
        endDate={tournament.end_date}
        timeZone={resolveTimeZone(tournament.timezone)}
      />

      {refunds && refunds.length > 0 && (
        <RefundsSection
          refunds={refunds}
          timeZone={resolveTimeZone(tournament.timezone)}
        />
      )}

      {chargebacks && chargebacks.length > 0 && (
        <ChargebacksSection
          chargebacks={chargebacks}
          timeZone={resolveTimeZone(tournament.timezone)}
        />
      )}

      {/* Participants table */}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-cinzel text-text-primary text-base font-bold tracking-wide">
            {t("participants", { count: participants.length })}
          </h2>
          {participants.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder={t("search")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="input w-56 text-sm"
              />
              {/* The export is org owner/admin only, so not the admin's view. */}
              {!isAdminView && results?.state !== "final" && (
                <a href={exportUrl} download className={EXPORT_LINK_CLASS}>
                  {t("export")}
                </a>
              )}
            </div>
          )}
        </div>

        {!isAdminView && participants.length > 0 && tournament.end_date && (
          <p className="font-lato text-text-muted mb-3 text-xs">
            {t(results?.state === "final" ? "exportClosed" : "exportUntil", {
              date: formatCalendarDate(
                lastExportDay(tournament.end_date),
                undefined,
                locale,
              ),
            })}
          </p>
        )}

        {notEligible > 0 && (
          <p role="status" className="font-lato text-danger mb-3 text-xs">
            {t("notEligibleNote", { count: notEligible })}
          </p>
        )}

        {participants.length === 0 ? (
          <div className="card px-5 py-10 text-center">
            <p className="font-lato text-text-muted text-sm">
              {t("noRegistrations")}
            </p>
          </div>
        ) : (
          <div className="card overflow-hidden overflow-x-auto">
            <table className="w-full min-w-160 border-collapse">
              <thead>
                <tr className="border-border bg-bg-raised border-b">
                  <th className="font-cinzel text-text-muted w-10 px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    #
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    {t("columns.player")}
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
                    {t("columns.fideId")}
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    {t("columns.rating")}
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
                    {t("columns.feeTier")}
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    {t("columns.status")}
                  </th>
                  <th className="font-cinzel text-text-muted px-4 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
                    {t("columns.registered")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="font-lato text-text-muted px-4 py-8 text-center text-sm"
                    >
                      {t("noMatch")}
                    </td>
                  </tr>
                ) : (
                  filtered.map((p) => {
                    const regStatus = p.charged_back
                      ? {
                          label: t("notEligible"),
                          className: NOT_ELIGIBLE_CLASS,
                        }
                      : isOneOf(REG_STATUSES, p.status)
                        ? {
                            label: t(`regStatus.${p.status}`),
                            className: REG_STATUS_CLASS[p.status],
                          }
                        : {
                            label: toTitleCase(p.status),
                            className:
                              "bg-bg-raised text-text-muted border border-border",
                          };
                    return (
                      <tr
                        key={p.id}
                        className="border-border hover:bg-bg-raised border-b transition-colors duration-100 last:border-b-0"
                      >
                        <td className="px-4 py-3">
                          <span className="font-lato text-text-muted text-sm">
                            {p.index}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-lato text-text-primary text-sm font-semibold">
                            {p.name}
                          </span>
                          {p.national_rating_id != null &&
                            !p.national_rating_verified && (
                              <span className="font-lato text-text-muted block text-xs">
                                {tChess("nationalRatingIdUnconfirmedNote", {
                                  id: String(p.national_rating_id),
                                })}
                              </span>
                            )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-lato text-text-secondary text-sm">
                            {p.fide_id ?? "—"}
                          </span>
                          {p.fide_id != null && !p.fide_rating_verified && (
                            <span className="font-lato text-text-muted block text-xs">
                              {tChess("fideIdUnconfirmedNote")}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-lato text-text-secondary text-sm">
                            {p.rating ?? "—"}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-lato text-text-secondary text-sm">
                            {feeTierLabel(p.tier)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`font-cinzel rounded-md px-2 py-0.5 text-xs font-bold tracking-widest uppercase ${regStatus.className}`}
                          >
                            {regStatus.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-lato text-text-secondary text-sm">
                            {formatInstantDate(
                              p.registered_at,
                              resolveTimeZone(tournament.timezone),
                              { withZone: false, locale },
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Organizer actions: publish a draft / close registration / request cancellation */}
      {!isAdminView && (
        <TournamentActions
          orgId={orgId}
          tournamentId={tournament.id}
          status={tournament.status}
          startDate={tournament.start_date}
          endDate={tournament.end_date}
          timeZone={tournament.timezone}
          registrationClosedAt={tournament.registration_closed_at}
          registrationDeadline={tournament.registration_deadline}
          cancellationPending={cancellationPending}
          canCancel={canCancel}
          reschedule={reschedule}
          hasPaidRegistration={hasPaidRegistration}
        />
      )}
    </div>
  );
}
