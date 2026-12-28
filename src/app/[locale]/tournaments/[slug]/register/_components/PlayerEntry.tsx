"use client";

import { useLocale, useTranslations } from "next-intl";
import { formatRm } from "@/app/[locale]/tournaments/utils";
import type { FeeDescriber } from "@/app/[locale]/tournaments/_components/useFeeDescriber";
import type { TierOption } from "../_lib/tiers";
import type { PlayerProfile } from "../types";
import CompleteProfilePrompt, {
  type CompletableField,
} from "./CompleteProfilePrompt";

interface Props {
  index: number;
  heading: string | null;
  playerName: string | null;
  saveUrl: string | undefined;
  tiers: TierOption[];
  describe: FeeDescriber;
  now: Date;
  selectedFeeId: number;
  eligibilityError: string | null;
  serverError: string | null;
  missingFields: CompletableField[];
  dateOfBirth: string | null;
  nationality: string | null;
  onFeeChange: (feeId: number) => void;
  onProfileSaved: (updated: Partial<PlayerProfile>) => void;
  onLeaveOut: (() => void) | null;
}

export default function PlayerEntry({
  index,
  heading,
  playerName,
  saveUrl,
  tiers,
  describe,
  now,
  selectedFeeId,
  eligibilityError,
  serverError,
  missingFields,
  dateOfBirth,
  nationality,
  onFeeChange,
  onProfileSaved,
  onLeaveOut,
}: Props) {
  const t = useTranslations("Register");
  const locale = useLocale();
  const selected =
    tiers.find((tier) => tier.fee.id === selectedFeeId) ?? tiers[0];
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
  const selectId =
    index === 0 ? "register-fee-tier" : `register-fee-tier-${index}`;
  const noteId = `${selectId}-note`;
  const problem = eligibilityError ?? serverError;

  return (
    <div className="flex flex-col gap-4">
      <div className="card card--featured flex flex-col gap-3 p-6">
        {heading && (
          <h2 className="font-cinzel text-text-primary text-sm font-semibold tracking-wider">
            {heading}
          </h2>
        )}
        <label
          htmlFor={selectId}
          className="font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase"
        >
          {t("selectFee")}
        </label>

        <div className="relative">
          <select
            id={selectId}
            aria-describedby={noteId}
            aria-invalid={!!problem}
            value={selectedFeeId}
            onChange={(e) => onFeeChange(Number(e.target.value))}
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

          {problem && onLeaveOut && (
            <button
              type="button"
              onClick={onLeaveOut}
              className="font-lato text-text-muted hover:text-text-secondary mt-1 text-xs underline"
            >
              {playerName
                ? t("leaveOut", { name: playerName })
                : t("leaveYourselfOut")}
            </button>
          )}
        </div>
      </div>

      {!eligibilityError && missingFields.length > 0 && (
        <CompleteProfilePrompt
          missing={missingFields}
          dateOfBirth={dateOfBirth}
          nationality={nationality}
          onSaved={onProfileSaved}
          saveUrl={saveUrl}
          playerName={playerName}
        />
      )}
    </div>
  );
}
