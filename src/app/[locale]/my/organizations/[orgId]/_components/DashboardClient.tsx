"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/locales";
import type { OrganizerTournament } from "@/lib/tournaments/organizer-list";
import type { BankAccountStatus } from "@/services/payouts/bank-account";
import AgreementGate from "./AgreementGate";
import BankAccountNotice from "./BankAccountNotice";
import PendingNominations, {
  type PendingNomination,
} from "./PendingNominations";
import TournamentTable from "./TournamentTable";
import WinnersDue, { type WinnersDueTournament } from "./WinnersDue";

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
  tournament_count: number;
  recent_tournaments: OrganizerTournament[];
}

interface Props {
  data: DashboardData;
  /** Empty unless this user can accept them. See PendingNominations. */
  pendingNominations?: PendingNomination[];
  winnersDue?: WinnersDueTournament[];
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

export default function DashboardClient({
  data,
  pendingNominations = [],
  winnersDue = [],
}: Props) {
  const {
    organization,
    bank_account,
    stats,
    tournament_count,
    recent_tournaments,
  } = data;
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
        <div className="mb-3 flex items-baseline justify-between gap-4">
          <h2 className="font-cinzel text-text-primary text-base font-bold tracking-wide">
            {t("yourTournaments")}
          </h2>
          {tournament_count > 0 && (
            <Link
              href={`/my/organizations/${organization.id}/tournaments`}
              className="font-lato text-gold-bright shrink-0 text-sm hover:underline"
            >
              {t("viewAll", { count: tournament_count })}
            </Link>
          )}
        </div>

        {recent_tournaments.length === 0 ? (
          <div className="card px-5 py-12 text-center">
            <div className="mb-4 text-4xl opacity-20">♟</div>
            <p className="font-lato text-text-muted text-sm leading-relaxed">
              {t("noTournaments")}
            </p>
          </div>
        ) : (
          <TournamentTable
            tournaments={recent_tournaments}
            orgId={organization.id}
          />
        )}
      </div>
    </div>
  );
}
