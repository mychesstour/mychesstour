"use client";

import { useLocale, useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import SectionCard from "@/components/SectionCard";
import { Button } from "@/components/ui/button";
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
  canReadPayouts?: boolean;
}

export default function DashboardClient({
  data,
  pendingNominations = [],
  winnersDue = [],
  canReadPayouts = false,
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
  const formatCount = (count: number) =>
    count.toLocaleString(intlLocale(locale));
  const formatCents = (cents: number) =>
    t("money", {
      amount: (cents / 100).toLocaleString(intlLocale(locale), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    });

  const base = `/my/organizations/${organization.id}`;

  return (
    <div className="flex flex-col gap-6 px-4 py-6 lg:px-6">
      <div className="flex items-start justify-between gap-4">
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          {organization.name}
        </h1>
        <Button asChild>
          <Link href={`${base}/tournaments/create`}>
            <Plus aria-hidden="true" />
            {t("create")}
          </Link>
        </Button>
      </div>

      <div className="flex flex-col empty:hidden [&>section:last-child]:mb-0">
        <AgreementGate
          organizationId={organization.id}
          agreementVersion={organization.agreement_version ?? null}
        />
        <BankAccountNotice
          organizationId={organization.id}
          bankAccount={bank_account ?? null}
        />
        <PendingNominations
          organizationId={organization.id}
          nominations={pendingNominations}
        />
        <WinnersDue organizationId={organization.id} tournaments={winnersDue} />
      </div>

      <div className="@container/main">
        <div className="grid grid-cols-1 gap-4 @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
          <SectionCard
            label={t("stats.active")}
            value={formatCount(stats.active_tournaments)}
          />
          <SectionCard
            label={t("stats.registrations")}
            value={formatCount(stats.total_registrations)}
          />
          <SectionCard
            label={t("stats.revenue")}
            value={formatCents(stats.total_revenue_cents)}
          />
          <SectionCard
            label={t("stats.pendingPayout")}
            value={formatCents(stats.pending_payout_cents)}
            link={
              canReadPayouts
                ? {
                    href: `${base}/payouts`,
                    text: t("action.view"),
                    label: t("viewPayouts"),
                  }
                : undefined
            }
          />
        </div>
      </div>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <h2 className="font-cinzel text-text-primary text-base font-bold tracking-wide">
            {t("yourTournaments")}
          </h2>
          {tournament_count > 0 && (
            <Button variant="outline" size="sm" asChild>
              <Link href={`${base}/tournaments`}>
                {t("viewAll", { count: tournament_count })}
              </Link>
            </Button>
          )}
        </div>

        {recent_tournaments.length === 0 ? (
          <p className="border-border text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
            {t("noTournaments")}
          </p>
        ) : (
          <TournamentTable
            tournaments={recent_tournaments}
            orgId={organization.id}
          />
        )}
      </section>
    </div>
  );
}
