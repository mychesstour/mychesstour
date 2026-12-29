"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatRm } from "@/app/[locale]/tournaments/utils";
import type { FeeDescriber } from "@/app/[locale]/tournaments/_components/useFeeDescriber";
import type { TierOption } from "../_lib/tiers";

export interface FeeRow {
  id: string;
  heading: string | null;
  playerName: string | null;
  tiers: TierOption[];
  tier: TierOption;
  problem: string | null;
  onFeeChange: (feeId: number) => void;
  onLeaveOut: (() => void) | null;
}

interface Props {
  rows: FeeRow[];
  describe: FeeDescriber;
  now: Date;
}

export default function FeeForm({ rows, describe, now }: Props) {
  const t = useTranslations("Register");
  const headingId = useId();
  if (rows.length === 0) return null;
  const named = rows.some((row) => row.heading);

  return (
    <div
      role={named ? "group" : undefined}
      aria-labelledby={named ? headingId : undefined}
      className="card card--featured flex flex-col gap-5 p-6"
    >
      {named && (
        <h2
          id={headingId}
          className="font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase"
        >
          {t("selectFee")}
        </h2>
      )}
      {rows.map((row, index) => (
        <FeeSelect
          key={row.id}
          row={row}
          selectId={
            index === 0 ? "register-fee-tier" : `register-fee-tier-${index}`
          }
          describe={describe}
          now={now}
        />
      ))}
    </div>
  );
}

interface FeeSelectProps {
  row: FeeRow;
  selectId: string;
  describe: FeeDescriber;
  now: Date;
}

function FeeSelect({ row, selectId, describe, now }: FeeSelectProps) {
  const t = useTranslations("Register");
  const locale = useLocale();
  const { heading, playerName, tiers, tier: selected, problem } = row;
  const subtitle = [
    ...describe.conditions(selected.fee),
    ...describe.periodNotes(selected.fee, now),
  ].join(" · ");
  const optionLabel = ({ fee }: TierOption) => {
    const label = describe.label(fee.tier);
    const shared = tiers.some(
      (other) => other.fee.id !== fee.id && other.fee.tier === fee.tier,
    );
    return shared ? `${label} (${describe.conditions(fee).join(", ")})` : label;
  };
  const noteId = `${selectId}-note`;

  return (
    <div
      className={
        heading
          ? "grid gap-x-4 gap-y-2 sm:grid-cols-[8rem_minmax(0,1fr)]"
          : "flex flex-col gap-3"
      }
    >
      <label
        htmlFor={selectId}
        className={
          heading
            ? "font-lato text-text-primary text-sm wrap-anywhere sm:pt-2.5"
            : "font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase"
        }
      >
        {heading ?? t("selectFee")}
      </label>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="relative">
          <select
            id={selectId}
            aria-describedby={noteId}
            aria-invalid={!!problem}
            value={selected.fee.id}
            onChange={(e) => row.onFeeChange(Number(e.target.value))}
            className="border-border bg-bg-raised font-lato text-text-primary focus:border-gold-bright w-full cursor-pointer appearance-none rounded-md border px-3 py-2.5 pr-8 text-sm transition-colors focus:outline-none"
          >
            {tiers.map((tier) => (
              <option
                key={tier.fee.id}
                value={tier.fee.id}
                disabled={!tier.eligible}
              >
                {optionLabel(tier)} — {formatRm(tier.amount_cents, locale)}
                {tier.eligible ? "" : t("ineligibleOption")}
              </option>
            ))}
          </select>
          <span
            className="text-text-muted pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs"
            aria-hidden="true"
          >
            ▾
          </span>
        </div>

        <div id={noteId} aria-live="polite">
          {subtitle && !problem && (
            <p className="font-lato text-text-muted text-xs">{subtitle}</p>
          )}

          {problem && (
            <p className="font-lato text-xs text-amber-400">{problem}</p>
          )}

          {problem && row.onLeaveOut && (
            <button
              type="button"
              onClick={row.onLeaveOut}
              className="font-lato text-text-muted hover:text-text-secondary mt-1 text-xs underline"
            >
              {playerName
                ? t("leaveOut", { name: playerName })
                : t("leaveYourselfOut")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
