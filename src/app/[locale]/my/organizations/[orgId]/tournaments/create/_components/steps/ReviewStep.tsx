"use client";

import React from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { useTournamentWizard } from "../TournamentWizardContext";
import type { FeeTier, PrizeRow } from "../../types";
import { pricesOf } from "../entryFees";
import { countryName } from "@/lib/reference/countries";
import { useFormatLabel } from "@/app/[locale]/tournaments/_components/useFormatLabel";
import {
  VENUE_TIME_ZONES,
  formatCalendarDate,
  timeZoneAbbreviation,
} from "@/lib/tournaments/datetime";
import { timeZoneForRegion } from "@/lib/tournaments/venues";
import { organizerReceivesCents } from "@/lib/commission/amounts";
import { formatRate } from "@/lib/commission/rate";
import { useCommissionTerms } from "../useCommissionTerms";
import { placementLabel } from "@/lib/tournaments/prizes";

function fmtRM(val: number): string {
  return `RM ${val.toFixed(2)}`;
}

// Wizard dates are calendar dates at the venue ("2026-08-10"), formatted from
// their own parts so the preview shows the day the organizer picked rather than
// what new Date() makes of it in the browser's timezone.
function fmtDate(date: string, locale: Locale): string {
  if (!date) return "—";
  return formatCalendarDate(date, undefined, locale);
}

// The deadline input is a wall-clock time at the venue, so it is echoed back
// verbatim and labelled with the zone it belongs to.
function fmtDateTime(local: string, timeZone: string, locale: Locale): string {
  if (!local) return "—";
  const [date, time = ""] = local.split("T");
  return `${formatCalendarDate(date, undefined, locale)}${time ? `, ${time}` : ""} (${timeZoneAbbreviation(timeZone)})`;
}

function tierSubLabel(
  tier: FeeTier,
  t: ReturnType<typeof useTranslations<"Wizard.review">>,
  locale: Locale,
): string {
  switch (tier.type) {
    case "titled_players":
      return tier.titles.length > 0 ? tier.titles.join(", ") : "";
    case "rating_based":
      if (tier.ratingFrom !== "" && tier.ratingTo !== "") {
        return `${tier.ratingFrom}–${tier.ratingTo}`;
      }
      return "";
    case "age_based":
      if (tier.ageFrom !== "" && tier.ageTo !== "") {
        return t("ageYears", { from: tier.ageFrom, to: tier.ageTo });
      }
      return "";
    case "nationality":
      return tier.nationality ? countryName(tier.nationality, locale) : "";
    case "oku":
      return "";
  }
}

function SectionCard({
  title,
  onEdit,
  children,
  last,
}: {
  title: string;
  onEdit: () => void;
  children: React.ReactNode;
  last?: boolean;
}) {
  const t = useTranslations("Wizard.review");
  return (
    <div
      className={`border-border bg-bg-base rounded-lg border p-5 ${last ? "" : "mb-4"}`}
    >
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-cinzel text-text-primary text-sm font-semibold">
          {title}
        </h3>
        <button
          type="button"
          className="font-lato border-border text-text-muted hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-3 py-1 text-xs transition duration-200"
          onClick={onEdit}
        >
          {t("edit")}
        </button>
      </div>
      {children}
    </div>
  );
}

function InfoGrid({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <div
      className="font-lato text-text-muted text-sm"
      style={{
        display: "grid",
        gridTemplateColumns: "130px 1fr",
        gap: "6px 16px",
      }}
    >
      {rows.map(([label, value]) => (
        <React.Fragment key={label}>
          <span className="text-text-disabled">{label}</span>
          <span className="text-text-muted">{value || "—"}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

export default function ReviewStep() {
  const {
    basicInfoData,
    formatData,
    feesData,
    prizesData,
    payoutData,
    goToStep,
    commission,
  } = useTournamentWizard();
  const t = useTranslations("Wizard.review");
  const tWizard = useTranslations("Wizard");
  const tChess = useTranslations("Chess");
  const locale = useLocale() as Locale;
  const formatLabel = useFormatLabel();
  const describeTerms = useCommissionTerms();

  // ── Basic Info ────────────────────────────────────────────

  const timeZone = timeZoneForRegion(
    basicInfoData.venueCountry,
    basicInfoData.venueState,
  );
  const timeZoneLabel = `${
    VENUE_TIME_ZONES.find((z) => z.id === timeZone)?.label ?? timeZone
  } (${timeZoneAbbreviation(timeZone)})`;

  const basicRows: [string, React.ReactNode][] = [
    [t("rows.name"), basicInfoData.name || "—"],
    ...(basicInfoData.description
      ? ([[t("rows.description"), basicInfoData.description]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    [t("rows.venue"), basicInfoData.venueName || "—"],
    [t("rows.city"), basicInfoData.venueCity || "—"],
    [t("rows.state"), basicInfoData.venueState || "—"],
    [t("rows.timezone"), timeZoneLabel],
  ];

  // ── Format & Schedule ─────────────────────────────────────

  const systemKey = (
    {
      Swiss: "swiss",
      "Round Robin": "roundRobin",
      Knockout: "knockout",
    } as const
  )[formatData.system as "Swiss" | "Round Robin" | "Knockout"];
  const formatSummary = [
    systemKey ? tChess(`systems.${systemKey}`) : formatData.system,
    formatData.rounds
      ? tChess("rounds", { count: Number(formatData.rounds) })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const timeControl = (() => {
    const parts: string[] = [];
    if (formatData.baseTime !== "")
      parts.push(t("baseMinutes", { minutes: formatData.baseTime }));
    if (formatData.increment)
      parts.push(t("incrementSeconds", { seconds: formatData.increment }));
    if (formatData.delay)
      parts.push(t("delaySeconds", { seconds: formatData.delay }));
    return (
      [
        formatData.formatType ? formatLabel(formatData.formatType) : "",
        parts.join(" + "),
      ]
        .filter(Boolean)
        .join(" · ") || "—"
    );
  })();

  const dates = (() => {
    const start = fmtDate(formatData.startDate, locale);
    const end = fmtDate(formatData.endDate, locale);
    if (!formatData.startDate) return "—";
    if (formatData.startDate === formatData.endDate || !formatData.endDate)
      return start;
    return `${start} – ${end}`;
  })();

  const ratingLabels =
    [
      formatData.fideRated ? tChess("fideRated") : null,
      formatData.nationalRated ? tChess("nationalRated") : null,
    ]
      .filter(Boolean)
      .join(", ") || tChess("unrated");

  const restrictionsSummary =
    formatData.restrictions.length > 0
      ? formatData.restrictions
          .map((r) => `${tWizard(`restrictionKinds.${r.kind}`)} ${r.value}`)
          .join(", ")
      : null;

  const hasAgeRule =
    formatData.restrictions.some(
      (r) => r.kind === "min_age" || r.kind === "max_age",
    ) ||
    feesData.tiers.some((tier) => tier.type === "age_based");

  const formatRows: [string, React.ReactNode][] = [
    [t("rows.format"), formatSummary || "—"],
    [t("rows.timeControl"), timeControl],
    [t("rows.dates"), dates],
    [
      t("rows.deadline"),
      fmtDateTime(formatData.registrationDeadline, timeZone, locale),
    ],
    [t("schedule"), t("scheduleItems", { count: formatData.schedule?.length ?? 0 })],
    [t("rows.rating"), ratingLabels],
    [
      t("rows.capacity"),
      formatData.maxParticipants
        ? t("players", { count: Number(formatData.maxParticipants) })
        : t("noLimit"),
    ],
    ...(hasAgeRule
      ? ([
          [
            t("rows.ageCutoff"),
            tWizard(`format.ageCutoff.${formatData.ageCutoff}.label`),
          ],
        ] as [string, React.ReactNode][])
      : []),
    ...(restrictionsSummary
      ? ([[t("rows.restrictions"), restrictionsSummary]] as [
          string,
          React.ReactNode,
        ][])
      : []),
  ];

  // ── Entry Fees ────────────────────────────────────────────

  const allTiers = [
    {
      id: "standard",
      label: tChess("standardFee"),
      subLabel: "",
      prices: pricesOf(feesData, null),
    },
    ...feesData.tiers.map((tier) => ({
      id: tier.id,
      label: tWizard(`tierTypes.${tier.type}`),
      subLabel: tierSubLabel(tier, t, locale),
      prices: pricesOf(feesData, tier),
    })),
  ];

  // ── Prizes ────────────────────────────────────────────────

  const prizeValue = (row: Pick<PrizeRow, "amount" | "items" | "description">) =>
    [
      row.amount !== "" ? fmtRM(Number(row.amount)) : null,
      ...(row.items ?? [])
        .filter((item) => item !== "other")
        .map((item) => tWizard(`prizes.items.${item}`)),
      row.description,
    ]
      .filter(Boolean)
      .join(" · ") || "—";
  const hasCategories = prizesData.categories.length > 0;
  const hasSpecialPrizes = prizesData.specialPrizes.length > 0;

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">{t("intro")}</p>

      {/* Basic Information */}
      <SectionCard title={t("basicInfo")} onEdit={() => goToStep(0)}>
        <InfoGrid rows={basicRows} />
      </SectionCard>

      {/* Format & Schedule */}
      <SectionCard title={t("formatSchedule")} onEdit={() => goToStep(1)}>
        <InfoGrid rows={formatRows} />
      </SectionCard>

      {/* Entry Fees */}
      <SectionCard title={t("entryFees")} onEdit={() => goToStep(2)}>
        <table className="font-lato text-text-muted w-full border-collapse text-sm">
          <thead>
            <tr className="text-text-disabled text-xs tracking-wide uppercase">
              <th scope="col" className="pb-1 text-left font-semibold">
                {t("tier")}
              </th>
              <th scope="col" className="pb-1 pl-4 text-right font-semibold">
                {t("playerPays")}
              </th>
              <th scope="col" className="pb-1 pl-4 text-right font-semibold">
                {t("youReceive")}
              </th>
            </tr>
          </thead>
          {allTiers.map((tier) => {
            const single = tier.prices.length === 1;
            const name = (
              <>
                {tier.label}
                {tier.subLabel && (
                  <span className="text-text-disabled ml-1.5 text-xs">
                    ({tier.subLabel})
                  </span>
                )}
              </>
            );
            return (
              <tbody key={tier.id}>
                {!single && (
                  <tr>
                    <th
                      scope="rowgroup"
                      colSpan={3}
                      className="pt-1.5 text-left font-normal"
                    >
                      {name}
                    </th>
                  </tr>
                )}
                {tier.prices.map(({ period, cents }) => (
                  <tr key={period}>
                    <th
                      scope="row"
                      className={`py-0.5 text-left font-normal ${single ? "" : "text-text-disabled pl-4"}`}
                    >
                      {single ? name : tWizard(`fees.period.${period}`)}
                    </th>
                    <td className="py-0.5 pl-4 text-right font-mono whitespace-nowrap tabular-nums">
                      {cents === 0 ? tWizard("fees.free") : fmtRM(cents / 100)}
                    </td>
                    <td
                      className={`py-0.5 pl-4 text-right font-mono font-semibold whitespace-nowrap tabular-nums ${cents === 0 ? "text-text-muted" : "text-gold-bright"}`}
                    >
                      {commission
                        ? fmtRM(
                            organizerReceivesCents(
                              cents,
                              commission.rate,
                              commission.minCents,
                            ) / 100,
                          )
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
        <div className="font-lato text-text-disabled mt-2 text-xs">
          <p>
            {commission
              ? t("commissionRate", { rate: formatRate(commission.rate) })
              : t("commission")}
          </p>
          {commission &&
            describeTerms(commission).map((line) => <p key={line}>{line}</p>)}
        </div>
      </SectionCard>

      {/* Prizes */}
      <SectionCard title={t("prizes")} onEdit={() => goToStep(3)}>
        <div className="font-lato text-text-muted text-sm">
          {!hasCategories && !hasSpecialPrizes && (
            <p className="text-text-disabled">{t("noPrizes")}</p>
          )}

          {hasCategories &&
            prizesData.categories.map((cat, catIdx) => (
              <div key={cat.id} className={catIdx > 0 ? "mt-4" : ""}>
                <p className="text-text-disabled mb-1 text-xs font-semibold tracking-widest uppercase">
                  {cat.name || t("unnamedCategory")}
                  {cat.is_oku && ` · ${t("okuPrize")}`}
                </p>
                {cat.prizes.map((row) => (
                  <div key={row.id} className="flex justify-between py-0.5">
                    <span>
                      {row.placement === ""
                        ? "—"
                        : placementLabel(row.placement, locale)}
                    </span>
                    <span className="font-mono tabular-nums">
                      {prizeValue(row)}
                    </span>
                  </div>
                ))}
              </div>
            ))}

          {hasSpecialPrizes && (
            <div className={hasCategories ? "mt-4" : ""}>
              <p className="text-text-disabled mb-1 text-xs font-semibold tracking-widest uppercase">
                {t("special")}
              </p>
              {prizesData.specialPrizes.map((sp) => (
                <div key={sp.id} className="flex justify-between py-0.5">
                  <span>
                    {sp.name}
                    {sp.is_oku && ` · ${t("okuPrize")}`}
                  </span>
                  <span className="font-mono tabular-nums">
                    {prizeValue(sp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </SectionCard>

      {/* Payout */}
      <SectionCard
        title={t("payoutRecipient")}
        onEdit={() => goToStep(4)}
        last
      >
        <p className="font-lato text-text-muted text-sm">
          {payoutData.beneficiaryOrgId
            ? t(payoutData.accepted ? "nominatedAccepted" : "nominatedPending", {
                name: payoutData.beneficiaryOrgName || t("nominatedOrg"),
              })
            : t("yourOrg")}
        </p>
      </SectionCard>
    </div>
  );
}
