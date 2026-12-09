"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/locales";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import type { BankAccountStatus } from "@/services/payouts/bank-account";
import AgreementGate from "./AgreementGate";
import BankAccountNotice from "./BankAccountNotice";
import PendingNominations, {
  type PendingNomination,
} from "./PendingNominations";
import WinnersDue, { type WinnersDueTournament } from "./WinnersDue";

type TournamentStatus =
  | "draft"
  | "pending_funding"
  | "published"
  | "ongoing"
  | "completed"
  | "cancelled";

interface RecentTournament {
  id: string;
  name: string;
  start_date: string;
  current_participants: number;
  max_participants: number;
  status: TournamentStatus;
}

interface Stats {
  active_tournaments: number;
  total_registrations: number;
  total_revenue_cents: number;
  pending_payout_cents: number;
}

interface DashboardData {
  organization: { id: string; name: string; agreement_version?: string | null };
  bank_account?: {
    status: BankAccountStatus;
    rejection_reason: string | null;
  } | null;
  stats: Stats;
  recent_tournaments: RecentTournament[];
}

interface Props {
  data: DashboardData;
  /** Empty unless this user can accept them. See PendingNominations. */
  pendingNominations?: PendingNomination[];
  winnersDue?: WinnersDueTournament[];
}

const STATUS_CLASS: Record<TournamentStatus, string> = {
  draft: "bg-bg-raised text-text-muted border border-border",
  pending_funding: "bg-warning/15 text-warning border border-warning/20",
  published: "bg-success/10 text-success border border-success/20",
  ongoing: "bg-warning/15 text-warning border border-warning/20",
  completed: "bg-bg-raised text-text-muted border border-border",
  cancelled: "bg-danger/15 text-danger border border-danger/20",
};

function getActionConfig(status: TournamentStatus): {
  label: "edit" | "manage" | "view";
  pathSuffix: string;
} {
  switch (status) {
    case "draft":
      return { label: "edit", pathSuffix: "/edit" };
    case "pending_funding":
    case "published":
    case "ongoing":
      return { label: "manage", pathSuffix: "" };
    case "completed":
    case "cancelled":
    default:
      return { label: "view", pathSuffix: "" };
  }
}

function StatCard({
  label,
  value,
  href,
}: {
  label: string;
  value: string | number;
  href?: string;
}) {
  const body = (
    <>
      <p className="font-lato text-text-muted text-xs tracking-widest uppercase">
        {label}
      </p>
      <p className="font-cinzel text-text-primary text-2xl font-bold">
        {value}
      </p>
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="card flex flex-col gap-1 px-5 py-4 no-underline transition-shadow duration-150 hover:shadow-[0_4px_20px_var(--color-grandiose-hover)]"
      >
        {body}
      </Link>
    );
  }

  return <div className="card flex flex-col gap-1 px-5 py-4">{body}</div>;
}

interface TournamentRowProps {
  tournament: RecentTournament;
  orgId: string;
}

function TournamentRow({ tournament: t, orgId }: TournamentRowProps) {
  const tDashboard = useTranslations("OrgDashboard");
  const tStatus = useTranslations("OrgTournamentStatus");
  const locale = useLocale();
  const status = t.status in STATUS_CLASS ? t.status : "draft";
  const statusConfig = {
    label: tStatus(status),
    className: STATUS_CLASS[status],
  };
  const actionConfig = getActionConfig(t.status);
  const basePath = `/my/organizations/${orgId}/tournaments/${t.id}`;
  const isDimmed = t.status === "completed" || t.status === "cancelled";

  return (
    <tr
      className={`border-border hover:bg-bg-raised border-b transition-colors last:border-b-0 duration-100${isDimmed ? "opacity-60" : ""}`}
    >
      <td className="px-5 py-3.5">
        <span className="font-lato text-text-primary text-sm font-semibold">
          {t.name}
        </span>
      </td>
      <td className="px-5 py-3.5 whitespace-nowrap">
        <span className="font-lato text-text-secondary text-sm">
          {formatCalendarDate(t.start_date, undefined, locale)}
        </span>
      </td>
      <td className="px-5 py-3.5 whitespace-nowrap">
        <span className="font-lato text-text-secondary text-sm">
          {t.current_participants} / {t.max_participants}
        </span>
      </td>
      <td className="px-5 py-3.5">
        <span
          className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest whitespace-nowrap uppercase ${statusConfig.className}`}
        >
          {statusConfig.label}
        </span>
      </td>
      <td className="px-5 py-3.5 text-right">
        <Link
          href={`${basePath}${actionConfig.pathSuffix}`}
          className="font-cinzel text-gold-bright border-gold-bright/40 hover:border-gold-bright hover:bg-int-gold-bg inline-flex cursor-pointer items-center rounded-md border bg-transparent px-3 py-1.5 text-xs font-bold tracking-widest uppercase transition duration-150"
        >
          {tDashboard(`action.${actionConfig.label}`)}
        </Link>
      </td>
    </tr>
  );
}

export default function DashboardClient({
  data,
  pendingNominations = [],
  winnersDue = [],
}: Props) {
  const { organization, bank_account, stats, recent_tournaments } = data;
  const t = useTranslations("OrgDashboard");
  const locale = useLocale();
  const formatCents = (cents: number) =>
    t("money", {
      amount: (cents / 100).toLocaleString(intlLocale(locale), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    });

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      {/* Header */}
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
            {organization.name}
          </h1>
          <p className="font-lato text-text-muted mt-1 text-sm">
            {t("subtitle")}
          </p>
        </div>
        <Link
          href={`/my/organizations/${organization.id}/tournaments/create`}
          className="font-cinzel text-bg-base shrink-0 cursor-pointer rounded-md border-0 px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200 hover:opacity-90"
          style={{
            background:
              "linear-gradient(135deg, var(--color-gold-bright), var(--color-gold-deep))",
          }}
        >
          {t("create")}
        </Link>
      </div>

      {/* Agreement gate — renders nothing when the current version is accepted */}
      <AgreementGate
        organizationId={organization.id}
        agreementVersion={organization.agreement_version ?? null}
      />

      {/* The other thing that silently stops a payout. Renders nothing once the
          bank account is verified. */}
      <BankAccountNotice
        organizationId={organization.id}
        bankAccount={bank_account ?? null}
      />

      <PendingNominations
        organizationId={organization.id}
        nominations={pendingNominations}
      />

      <WinnersDue organizationId={organization.id} tournaments={winnersDue} />

      {/* Stats */}
      <div className="mb-8 grid grid-cols-2 gap-3">
        <StatCard label={t("stats.active")} value={stats.active_tournaments} />
        <StatCard
          label={t("stats.registrations")}
          value={stats.total_registrations}
        />
        <StatCard
          label={t("stats.revenue")}
          value={formatCents(stats.total_revenue_cents)}
        />
        <StatCard
          label={t("stats.pendingPayout")}
          value={formatCents(stats.pending_payout_cents)}
          href={`/my/organizations/${organization.id}/payouts`}
        />
      </div>

      {/* Quick Links */}
      <div className="mb-8">
        <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
          {t("manage")}
        </h2>
        <div className="flex flex-col gap-3">
          <Link
            href={`/my/organizations/${organization.id}/members`}
            className="card flex items-center justify-between px-5 py-4 no-underline transition-shadow duration-150 hover:shadow-[0_4px_20px_var(--color-grandiose-hover)]"
          >
            <div className="flex items-center gap-3">
              <span className="text-gold-bright text-xl">♟</span>
              <div>
                <p className="font-lato text-text-primary text-sm font-semibold">
                  {t("members")}
                </p>
                <p className="font-lato text-text-muted mt-0.5 text-xs">
                  {t("membersHint")}
                </p>
              </div>
            </div>
            <span className="text-text-muted text-lg">›</span>
          </Link>

          <Link
            href={`/my/organizations/${organization.id}/settings`}
            className="card flex items-center justify-between px-5 py-4 no-underline transition-shadow duration-150 hover:shadow-[0_4px_20px_var(--color-grandiose-hover)]"
          >
            <div className="flex items-center gap-3">
              <span className="text-gold-bright text-xl">♜</span>
              <div>
                <p className="font-lato text-text-primary text-sm font-semibold">
                  {t("settings")}
                </p>
                <p className="font-lato text-text-muted mt-0.5 text-xs">
                  {t("settingsHint")}
                </p>
              </div>
            </div>
            <span className="text-text-muted text-lg">›</span>
          </Link>
        </div>
      </div>

      {/* Tournament Table */}
      <div>
        <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
          {t("yourTournaments")}
        </h2>

        {recent_tournaments.length === 0 ? (
          <div className="card px-5 py-12 text-center">
            <div className="mb-4 text-4xl opacity-20">♟</div>
            <p className="font-lato text-text-muted text-sm leading-relaxed">
              {t("noTournaments")}
            </p>
          </div>
        ) : (
          <div className="card overflow-hidden overflow-x-auto">
            <table className="w-full min-w-150 border-collapse">
              <thead>
                <tr className="border-border bg-bg-raised border-b">
                  <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    {t("columns.tournament")}
                  </th>
                  <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
                    {t("columns.date")}
                  </th>
                  <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
                    {t("columns.registrations")}
                  </th>
                  <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest uppercase">
                    {t("columns.status")}
                  </th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody>
                {recent_tournaments.map((t) => (
                  <TournamentRow
                    key={t.id}
                    tournament={t}
                    orgId={organization.id}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
