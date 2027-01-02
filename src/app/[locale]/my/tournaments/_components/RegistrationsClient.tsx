"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Fragment, useState, useMemo } from "react";
import type { PlayerRegistration, RegistrationStatus } from "../types";
import type { TournamentFormat, TimeControl } from "@/app/[locale]/tournaments/types";
import { formatRinggit } from "@/services/payouts/format";
import {
  formatCalendarDate,
  formatInstantDate,
} from "@/lib/tournaments/datetime";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { joinNames } from "@/lib/text/join-names";
import { classifyRegistration, type RegistrationTab as Tab } from "../classify";
import { useFormatLabel } from "@/app/[locale]/tournaments/_components/useFormatLabel";
import RescheduleLines from "./RescheduleLines";

interface Props {
  registrations: PlayerRegistration[] | null;
}

type BadgeKind = RegistrationStatus | "payment_failed";

function StatusBadge({
  status,
  cancellationReason,
  tournamentCancelled,
}: {
  status: RegistrationStatus;
  cancellationReason: string | null;
  tournamentCancelled: boolean;
}) {
  const t = useTranslations("MyTournaments.status");
  const config: Record<BadgeKind, string> = {
    confirmed: "border-success/20 bg-success/10 text-success",
    pending_payment: "border-warning/20 bg-warning/15 text-warning",
    payment_failed: "border-danger/20 bg-danger/15 text-danger",
    cancelled: "border-border bg-secondary text-muted-foreground",
    withdrawn: "border-border bg-secondary text-muted-foreground",
  };

  const known: BadgeKind =
    status === "cancelled" && cancellationReason === "payment_failed"
      ? "payment_failed"
      : status in config
        ? status
        : "cancelled";
  const { label, className } = tournamentCancelled
    ? {
        label: t("tournamentCancelled"),
        className: "border-border bg-secondary text-muted-foreground",
      }
    : { label: t(known), className: config[known] };

  return (
    <Badge
      variant="outline"
      className={`shrink whitespace-normal sm:whitespace-nowrap ${className}`}
    >
      {label}
    </Badge>
  );
}

// Where a refund of the entry fee stands, so the player can follow
// the money the cancellation email promised (#511).
function RefundLine({
  refund,
}: {
  refund: PlayerRegistration["refunds"][number];
}) {
  const t = useTranslations("MyTournaments");
  const locale = useLocale();
  const amount = formatRinggit(refund.amount_cents, locale);

  if (refund.state === "refunded") {
    return (
      <p className="font-lato text-xs text-success mt-1">
        {refund.processed_at
          ? t("refundedOn", {
              amount,
              date: formatInstantDate(refund.processed_at, undefined, {
                locale,
              }),
            })
          : t("refunded", { amount })}
      </p>
    );
  }

  if (refund.state === "failed") {
    return (
      <p className="font-lato text-xs text-danger mt-1">
        {t("refundFailed", { amount, email: SUPPORT_EMAIL })}
      </p>
    );
  }

  return (
    <p className="font-lato text-xs text-warning mt-1">
      {t("refundProcessing", { amount })}
    </p>
  );
}

function RegistrationRow({
  registration,
  dimmed,
}: {
  registration: PlayerRegistration;
  dimmed: boolean;
}) {
  const t = useTranslations("MyTournaments");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  const formatLabel = useFormatLabel();
  const { tournament, status } = registration;
  const format = tournament.format as TournamentFormat;
  const tc = tournament.time_control as TimeControl;
  const reschedule = registration.reschedule ?? null;

  return (
    <TableRow className={`relative ${dimmed ? "opacity-60" : ""}`}>
      <TableCell className="px-4 py-3 align-top whitespace-normal sm:whitespace-nowrap">
        {formatCalendarDate(tournament.start_date, undefined, locale)}
      </TableCell>
      <TableCell className="w-full min-w-40 py-3 align-top whitespace-normal">
        <Link
          href={`/tournaments/${tournament.slug}`}
          className="text-text-primary hover:text-gold-bright font-semibold after:absolute after:inset-0 hover:underline"
        >
          {tournament.name}
        </Link>
        {registration.participant && (
          <p className="font-lato text-gold-bright mt-0.5 text-xs font-semibold">
            {t("for", { name: registration.participant.name })}
          </p>
        )}
        {registration.paid_with.length > 0 && (
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            {t("paidWith", {
              names: joinNames(registration.paid_with, locale),
            })}
          </p>
        )}
        <p className="font-lato text-text-muted mt-0.5 text-xs">
          {tournament.venue_name}
          {format && tc && (
            <>
              {" · "}
              {formatLabel(format.type)}
              {" · "}
              {tChess("timeControl", {
                base: tc.base_minutes,
                increment: tc.increment_seconds,
                delay: tc.delay_seconds,
              })}
            </>
          )}
        </p>
        {reschedule && (
          <RescheduleLines
            reschedule={reschedule}
            timeZone={tournament.timezone}
          />
        )}
        {registration.refunds.map((refund) => (
          <Fragment key={refund.created_at}>
            <RefundLine refund={refund} />
            {refund.note && (
              <p className="font-lato text-text-muted mt-0.5 text-xs">
                {t("refundPartOfFee", { note: refund.note })}
              </p>
            )}
          </Fragment>
        ))}
      </TableCell>
      <TableCell className="px-4 py-3 align-top whitespace-normal sm:whitespace-nowrap">
        <StatusBadge
          status={status}
          cancellationReason={registration.cancellation_reason}
          tournamentCancelled={tournament.status === "cancelled"}
        />
      </TableCell>
    </TableRow>
  );
}

function EmptyState({ tab }: { tab: Tab }) {
  const t = useTranslations("MyTournaments");
  return (
    <div className="text-center py-16 px-5">
      <div className="text-4xl mb-4 opacity-20">♟</div>
      <p className="font-lato text-sm text-text-muted leading-relaxed">
        {t(`empty.${tab}`)}
      </p>
      {tab === "upcoming" && (
        <Link
          href="/"
          className="btn-secondary mt-4 inline-block px-5 py-2 text-xs"
        >
          {t("browse")}
        </Link>
      )}
    </div>
  );
}

export default function RegistrationsClient({ registrations }: Props) {
  const t = useTranslations("MyTournaments");
  const loadFailed = registrations === null;
  const categorised = useMemo(() => {
    const ongoing: PlayerRegistration[] = [];
    const upcoming: PlayerRegistration[] = [];
    const past: PlayerRegistration[] = [];
    const cancelled: PlayerRegistration[] = [];

    const now = new Date();
    for (const reg of registrations ?? []) {
      const tab = classifyRegistration(reg, now);
      if (tab === "ongoing") ongoing.push(reg);
      else if (tab === "upcoming") upcoming.push(reg);
      else if (tab === "past") past.push(reg);
      else cancelled.push(reg);
    }

    // Ongoing: finishing soonest first. Upcoming: nearest start first. Past:
    // most recently finished first, by end_date, since a long event can end
    // after a later-starting short one. All stable, so ties keep the API's
    // most-recently-registered order.
    ongoing.sort((a, b) =>
      a.tournament.end_date.localeCompare(b.tournament.end_date),
    );
    upcoming.sort((a, b) =>
      a.tournament.start_date.localeCompare(b.tournament.start_date),
    );
    past.sort((a, b) =>
      b.tournament.end_date.localeCompare(a.tournament.end_date),
    );

    return { ongoing, upcoming, past, cancelled };
  }, [registrations]);

  // A player in the middle of a tournament lands on it; everyone else on
  // Upcoming.
  const [activeTab, setActiveTab] = useState<Tab>(() =>
    categorised.ongoing.length > 0 ? "ongoing" : "upcoming",
  );

  const tabs: Array<{ key: Tab; count: number }> = [
    { key: "ongoing", count: categorised.ongoing.length },
    { key: "upcoming", count: categorised.upcoming.length },
    { key: "past", count: categorised.past.length },
    { key: "cancelled", count: categorised.cancelled.length },
  ];

  const items = categorised[activeTab];

  return (
    <div>
      <h1 className="font-cinzel text-2xl font-bold text-text-primary tracking-wide mb-1">
        {t("heading")}
      </h1>
      <p className="font-lato text-sm text-text-muted mb-6">{t("intro")}</p>

      {loadFailed ? (
        <div className="error-banner" role="alert">
          <p className="error-text">{t("loadFailed")}</p>
        </div>
      ) : (
        <>
          {/* Tabs */}
          <div className="border-border mb-5 flex overflow-x-auto border-b">
            {tabs.map(({ key, count }) => (
              <button
                key={key}
                onClick={() => setActiveTab(key)}
                className={`font-lato text-sm font-medium px-4 py-2.5 border-b-2 shrink-0 whitespace-nowrap transition-colors duration-150 cursor-pointer bg-transparent ${
                  activeTab === key
                    ? "text-text-primary border-gold-bright"
                    : "text-text-muted border-transparent hover:text-text-secondary"
                }`}
              >
                {t(`tabs.${key}`)}
                {count > 0 && (
                  <span
                    className={`ml-1.5 font-cinzel text-xs font-bold px-1.5 py-0.5 rounded-full ${
                      activeTab === key
                        ? "bg-gold-ghost text-gold-bright"
                        : "bg-bg-raised text-text-muted"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* Registration list */}
          {items.length === 0 ? (
            <EmptyState tab={activeTab} />
          ) : (
            <div className="border-border overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-4">{t("columns.date")}</TableHead>
                    <TableHead>{t("columns.tournament")}</TableHead>
                    <TableHead className="px-4">
                      {t("columns.status")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((reg) => (
                    <RegistrationRow
                      key={reg.id}
                      registration={reg}
                      dimmed={activeTab === "past"}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
