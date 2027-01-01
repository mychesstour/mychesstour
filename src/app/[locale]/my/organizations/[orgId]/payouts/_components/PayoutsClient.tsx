import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/locales";
import EarlyPayoutRequest from "./EarlyPayoutRequest";

export interface PayoutTournament {
  tournament_id: string;
  name: string;
  status: string;
  organizer: string | null;
  recipient: {
    organization_id: string | null;
    name: string | null;
    problem: string | null;
  };
  is_beneficiary: boolean;
  net_revenue_cents: number;
  paid_payouts_cents: number;
  available_cents: number;
  early_requests_used: number;
  /** Null on a tournament this org only receives as beneficiary. */
  early_payout: { cap_cents: number; blocked: string | null } | null;
}

export interface PayoutHistoryItem {
  id: string;
  tournament_id: string;
  tournament_name: string | null;
  kind: "automatic" | "early";
  amount_cents: number;
  status: "pending" | "processing" | "paid" | "failed";
  request_status: "pending" | "approved" | "rejected" | "closed";
  /** The organizer's reason, for an early request. */
  reason: string | null;
  review_note: string | null;
  failure_reason: string | null;
  gateway_receipt_url: string | null;
  created_at: string;
  processed_at: string | null;
  is_beneficiary: boolean;
}

export interface PayoutsData {
  tournaments: PayoutTournament[];
  payouts: PayoutHistoryItem[];
  /** Whether this viewer holds payout.request (owners). */
  can_request_early_payout: boolean;
}

const STATUS_CLASS: Record<PayoutHistoryItem["status"], string> = {
  pending: "bg-warning/15 text-warning border border-warning/20",
  processing: "bg-warning/15 text-warning border border-warning/20",
  paid: "bg-success/10 text-success border border-success/20",
  failed: "bg-danger/15 text-danger border border-danger/20",
};

function useFormatters() {
  const t = useTranslations("OrgPayouts");
  const locale = intlLocale(useLocale());
  return {
    cents: (cents: number) =>
      t("money", {
        amount: (cents / 100).toLocaleString(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      }),
    instant: (iso: string) =>
      new Date(iso).toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        year: "numeric",
      }),
  };
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="font-lato text-text-muted text-xs tracking-widest uppercase">
        {label}
      </p>
      <p className="font-cinzel text-text-primary mt-1 text-sm font-bold">
        {value}
      </p>
    </div>
  );
}

function TournamentCard({
  tournament: t,
  orgId,
  canRequest,
}: {
  tournament: PayoutTournament;
  orgId: string;
  canRequest: boolean;
}) {
  const tr = useTranslations("OrgPayouts");
  const format = useFormatters();
  return (
    <div className="card flex flex-col gap-3 px-5 py-4">
      <div>
        <h3 className="font-lato text-text-primary text-sm font-semibold">
          {t.name}
        </h3>
        {t.is_beneficiary ? (
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            {tr("organizedBy", { org: t.organizer ?? tr("anotherOrg") })}
          </p>
        ) : (
          t.recipient.organization_id !== orgId && (
            <p className="font-lato text-text-muted mt-0.5 text-xs">
              {tr("paidToBeneficiary", {
                name: t.recipient.name ?? tr("anotherOrg"),
              })}
            </p>
          )
        )}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Figure
          label={tr("netRevenue")}
          value={format.cents(t.net_revenue_cents)}
        />
        <Figure
          label={tr("paidOut")}
          value={format.cents(t.paid_payouts_cents)}
        />
        <Figure
          label={tr("available")}
          value={format.cents(t.available_cents)}
        />
      </div>

      {t.available_cents === 0 && (
        <p className="font-lato text-text-muted text-xs">
          {tr("nothingPayable")}
        </p>
      )}

      {t.recipient.problem && (
        <p className="font-lato text-warning text-xs">
          {tr("cantSend", { name: t.recipient.name ?? tr("theRecipient") })}{" "}
          {t.recipient.problem}
        </p>
      )}

      {t.early_payout && (
        <EarlyPayoutRequest
          orgId={orgId}
          tournamentId={t.tournament_id}
          capCents={t.early_payout.cap_cents}
          requestsUsed={t.early_requests_used}
          blocked={t.early_payout.blocked}
          canRequest={canRequest}
        />
      )}
    </div>
  );
}

// An early request's review comes before its transfer, so it is labelled by the
// review until it is approved.
function HistoryRow({ payout: p }: { payout: PayoutHistoryItem }) {
  const t = useTranslations("OrgPayouts");
  const format = useFormatters();
  const status =
    p.request_status === "pending"
      ? {
          label: t("status.awaitingReview"),
          className: "bg-warning/15 text-warning border border-warning/20",
        }
      : p.request_status === "rejected"
        ? {
            label: t("status.declined"),
            className: "bg-danger/15 text-danger border border-danger/20",
          }
        : p.request_status === "closed"
          ? {
              label: t("status.closed"),
              className: "bg-warning/15 text-warning border border-warning/20",
            }
          : {
              label: t(`status.${p.status}`),
              className: STATUS_CLASS[p.status],
            };
  return (
    <div className="border-border flex flex-col gap-1 border-b px-5 py-3.5 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-lato text-text-primary text-sm font-semibold">
            {p.tournament_name ?? t("tournament")}
          </p>
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            {p.kind === "early" ? t("early") : t("payout")}
            {p.is_beneficiary && t("asBeneficiary")} ·{" "}
            {format.instant(p.processed_at ?? p.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-cinzel text-text-primary text-sm font-bold whitespace-nowrap">
            {format.cents(p.amount_cents)}
          </span>
          <span
            className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest whitespace-nowrap uppercase ${status.className}`}
          >
            {status.label}
          </span>
        </div>
      </div>
      {p.reason && (
        <p className="font-lato text-text-muted text-xs">
          {t("for", { reason: p.reason })}
        </p>
      )}
      {p.request_status === "closed" && (
        <p className="font-lato text-text-muted text-xs">
          {t("closedReason")}
        </p>
      )}
      {p.review_note && (
        <p className="font-lato text-danger text-xs">
          {t("declinedReason", { reason: p.review_note })}
        </p>
      )}
      {p.failure_reason && (
        <p className="font-lato text-danger text-xs">{p.failure_reason}</p>
      )}
      {p.gateway_receipt_url && (
        <a
          href={p.gateway_receipt_url}
          target="_blank"
          rel="noreferrer"
          className="font-lato text-gold-bright text-xs hover:underline"
        >
          {t("receipt")}
        </a>
      )}
    </div>
  );
}

export default function PayoutsClient({
  orgId,
  data,
}: {
  orgId: string;
  data: PayoutsData;
}) {
  const { tournaments, payouts } = data;
  const t = useTranslations("OrgPayouts");

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <Link
        href={`/my/organizations/${orgId}`}
        className="font-lato text-text-muted hover:text-text-primary text-xs transition-colors"
      >
        {t("back")}
      </Link>

      <div className="mt-3 mb-6">
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          {t("heading")}
        </h1>
        <p className="font-lato text-text-muted mt-1 text-sm">{t("intro")}</p>
      </div>

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        {t("byTournament")}
      </h2>
      {tournaments.length === 0 ? (
        <div className="card mb-8 px-5 py-12 text-center">
          <div className="mb-4 text-4xl opacity-20">♟</div>
          <p className="font-lato text-text-muted text-sm leading-relaxed">
            {t("empty")}
          </p>
        </div>
      ) : (
        <div className="mb-8 flex flex-col gap-3">
          {tournaments.map((tournament) => (
            <TournamentCard
              key={tournament.tournament_id}
              tournament={tournament}
              orgId={orgId}
              canRequest={data.can_request_early_payout}
            />
          ))}
        </div>
      )}

      <h2 className="font-cinzel text-text-primary mb-3 text-base font-bold tracking-wide">
        {t("history")}
      </h2>
      {payouts.length === 0 ? (
        <p className="font-lato text-text-muted text-sm">{t("noPayouts")}</p>
      ) : (
        <div className="card overflow-hidden">
          {payouts.map((p) => (
            <HistoryRow key={p.id} payout={p} />
          ))}
        </div>
      )}
    </div>
  );
}
