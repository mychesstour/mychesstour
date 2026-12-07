"use client";

import React from "react";
import { useTournamentWizard } from "../TournamentWizardContext";
import type { FeeTier } from "../../types";
import { TIER_LABELS } from "../entryFees";
import { RESTRICTION_LABELS } from "../restrictions";
import {
  VENUE_TIME_ZONES,
  formatCalendarDate,
  timeZoneAbbreviation,
} from "@/lib/tournaments/datetime";
import { timeZoneForRegion } from "@/lib/tournaments/venues";
import { organizerReceivesCents } from "@/lib/commission/amounts";
import { formatRate } from "@/lib/commission/rate";
import { describeTerms } from "@/lib/commission/terms";

function fmtRM(val: number): string {
  return `RM ${val.toFixed(2)}`;
}

// Wizard dates are calendar dates at the venue ("2026-08-10"), formatted from
// their own parts so the preview shows the day the organizer picked rather than
// what new Date() makes of it in the browser's timezone.
function fmtDate(date: string): string {
  if (!date) return "—";
  return formatCalendarDate(date);
}

// The deadline input is a wall-clock time at the venue, so it is echoed back
// verbatim and labelled with the zone it belongs to.
function fmtDateTime(local: string, timeZone: string): string {
  if (!local) return "—";
  const [date, time = ""] = local.split("T");
  return `${formatCalendarDate(date)}${time ? `, ${time}` : ""} (${timeZoneAbbreviation(timeZone)})`;
}

function tierSubLabel(tier: FeeTier): string {
  switch (tier.type) {
    case "early_bird":
      return tier.validUntil ? `until ${fmtDate(tier.validUntil)}` : "";
    case "titled_players":
      return tier.titles.length > 0 ? tier.titles.join(", ") : "";
    case "rating_based":
      if (tier.ratingFrom !== "" && tier.ratingTo !== "") {
        return `${tier.ratingFrom}–${tier.ratingTo}`;
      }
      return "";
    case "age_based":
      if (tier.ageFrom !== "" && tier.ageTo !== "") {
        return `${tier.ageFrom}–${tier.ageTo} yrs`;
      }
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
          Edit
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

  // ── Basic Info ────────────────────────────────────────────

  const timeZone = timeZoneForRegion(
    basicInfoData.venueCountry,
    basicInfoData.venueState,
  );
  const timeZoneLabel = `${
    VENUE_TIME_ZONES.find((z) => z.id === timeZone)?.label ?? timeZone
  } (${timeZoneAbbreviation(timeZone)})`;

  const basicRows: [string, React.ReactNode][] = [
    ["Name", basicInfoData.name || "—"],
    ...(basicInfoData.description
      ? ([["Description", basicInfoData.description]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    ["Venue", basicInfoData.venueName || "—"],
    ["State", basicInfoData.venueState || "—"],
    ["Address", basicInfoData.venueAddress || "—"],
    ["Timezone", timeZoneLabel],
  ];

  // ── Format & Schedule ─────────────────────────────────────

  const formatSummary = [
    formatData.formatType,
    formatData.system,
    formatData.rounds ? `${formatData.rounds} rounds` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const timeControl = (() => {
    const parts: string[] = [];
    if (formatData.baseTime !== "") parts.push(`${formatData.baseTime} min`);
    if (formatData.increment)
      parts.push(`${formatData.increment} sec increment`);
    if (formatData.delay) parts.push(`${formatData.delay} sec delay`);
    return parts.join(" + ") || "—";
  })();

  const dates = (() => {
    const start = fmtDate(formatData.startDate);
    const end = fmtDate(formatData.endDate);
    if (!formatData.startDate) return "—";
    if (formatData.startDate === formatData.endDate || !formatData.endDate)
      return start;
    return `${start} – ${end}`;
  })();

  const ratingLabels =
    [
      formatData.fideRated ? "FIDE Rated" : null,
      formatData.mcfRated ? "MCF Rated" : null,
    ]
      .filter(Boolean)
      .join(", ") || "Unrated";

  const restrictionsSummary =
    formatData.restrictions.length > 0
      ? formatData.restrictions
          .map((r) => `${RESTRICTION_LABELS[r.kind]} ${r.value}`)
          .join(", ")
      : null;

  const formatRows: [string, React.ReactNode][] = [
    ["Format", formatSummary || "—"],
    ["Time Control", timeControl],
    ["Dates", dates],
    ["Deadline", fmtDateTime(formatData.registrationDeadline, timeZone)],
    [
      "Capacity",
      formatData.maxParticipants
        ? `${formatData.maxParticipants} players`
        : "—",
    ],
    ["Rating", ratingLabels],
    ...(restrictionsSummary
      ? ([["Restrictions", restrictionsSummary]] as [string, React.ReactNode][])
      : []),
  ];

  // ── Entry Fees ────────────────────────────────────────────

  const stdFee = Number(feesData.standardFee) || 0;
  const allTiers = [
    { id: "standard", label: "Standard", subLabel: "", organiserFee: stdFee },
    ...feesData.tiers.map((t) => ({
      id: t.type,
      label: TIER_LABELS[t.type],
      subLabel: tierSubLabel(t),
      organiserFee: Number(t.amount) || 0,
    })),
  ];

  // ── Prizes ────────────────────────────────────────────────

  const hasCategories = prizesData.categories.length > 0;
  const hasSpecialPrizes = prizesData.specialPrizes.length > 0;

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        Review &amp; Publish
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">
        Review your tournament details before publishing or saving as a draft.
      </p>

      {/* Basic Information */}
      <SectionCard title="Basic Information" onEdit={() => goToStep(0)}>
        <InfoGrid rows={basicRows} />
      </SectionCard>

      {/* Format & Schedule */}
      <SectionCard title="Format &amp; Schedule" onEdit={() => goToStep(1)}>
        <InfoGrid rows={formatRows} />
      </SectionCard>

      {/* Entry Fees */}
      <SectionCard title="Entry Fees" onEdit={() => goToStep(2)}>
        <div
          className="font-lato text-text-muted text-sm"
          style={{
            display: "grid",
            gridTemplateColumns: "1fr auto auto",
            gap: "4px 16px",
            alignItems: "center",
          }}
        >
          {/* Header row */}
          <span className="text-text-disabled text-xs font-semibold tracking-wide uppercase">
            Tier
          </span>
          <span className="text-text-disabled text-right text-xs font-semibold tracking-wide uppercase">
            Player Pays
          </span>
          <span className="text-text-disabled text-right text-xs font-semibold tracking-wide uppercase">
            You Receive
          </span>

          {/* Data rows */}
          {allTiers.map((tier) => {
            const feeCents = Math.round(tier.organiserFee * 100);
            const isFree = feeCents === 0;
            return (
              <React.Fragment key={tier.id}>
                <span>
                  {tier.label}
                  {tier.subLabel && (
                    <span className="text-text-disabled ml-1.5 text-xs">
                      ({tier.subLabel})
                    </span>
                  )}
                </span>
                <span className="text-right font-mono tabular-nums">
                  {isFree ? "Free" : fmtRM(tier.organiserFee)}
                </span>
                <span
                  className={`text-right font-mono font-semibold tabular-nums ${isFree ? "text-text-muted" : "text-gold-bright"}`}
                >
                  {commission
                    ? fmtRM(
                        organizerReceivesCents(feeCents, commission.rate) / 100,
                      )
                    : "—"}
                </span>
              </React.Fragment>
            );
          })}
        </div>
        <div className="font-lato text-text-disabled mt-2 text-xs">
          <p>
            {commission
              ? `MY Chess Tour deducts its platform commission of ${formatRate(commission.rate)} from each entry fee. Players pay the fee you set.`
              : "MY Chess Tour deducts its platform commission from each entry fee. Players pay the fee you set."}
          </p>
          {commission &&
            describeTerms(commission).map((line) => <p key={line}>{line}</p>)}
        </div>
      </SectionCard>

      {/* Prizes */}
      <SectionCard title="Prizes" onEdit={() => goToStep(3)}>
        <div className="font-lato text-text-muted text-sm">
          {!hasCategories && !hasSpecialPrizes && (
            <p className="text-text-disabled">No prizes defined.</p>
          )}

          {hasCategories &&
            prizesData.categories.map((cat, catIdx) => (
              <div key={cat.id} className={catIdx > 0 ? "mt-4" : ""}>
                <p className="text-text-disabled mb-1 text-xs font-semibold tracking-widest uppercase">
                  {cat.name || "Unnamed Category"}
                </p>
                {cat.prizes.map((row) => (
                  <div key={row.id} className="flex justify-between py-0.5">
                    <span>{row.placement}</span>
                    <span className="font-mono tabular-nums">
                      {row.amount !== "" ? fmtRM(Number(row.amount)) : "—"}
                    </span>
                  </div>
                ))}
              </div>
            ))}

          {hasSpecialPrizes && (
            <div className={hasCategories ? "mt-4" : ""}>
              <p className="text-text-disabled mb-1 text-xs font-semibold tracking-widest uppercase">
                Special
              </p>
              {prizesData.specialPrizes.map((sp) => (
                <div key={sp.id} className="flex justify-between py-0.5">
                  <span>{sp.name}</span>
                  <span className="font-mono tabular-nums">
                    {sp.amount !== "" ? fmtRM(Number(sp.amount)) : "—"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </SectionCard>

      {/* Payout */}
      <SectionCard title="Payout Recipient" onEdit={() => goToStep(4)} last>
        <p className="font-lato text-text-muted text-sm">
          {payoutData.beneficiaryOrgId
            ? `${payoutData.beneficiaryOrgName || "Nominated organization"} (${
                payoutData.accepted ? "accepted" : "must accept before anything changes"
              })`
            : "Your organization"}
        </p>
      </SectionCard>
    </div>
  );
}
