"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { FeesData, FeeTier, TierType } from "../../types";
import { useTournamentWizard } from "../TournamentWizardContext";
import LockedFieldset from "../LockedFieldset";
import {
  DEFAULT_LATE_START_HOURS,
  LATE_START_WINDOW_HOURS,
  TIER_TYPES,
  blankTier,
  hoursBeforeDeadline,
  lateFrom,
  lateStartOf,
  pricesOf,
  type PeriodPrice,
} from "../entryFees";
import { CHESS_TITLES } from "@/lib/tournaments/entry-fees";
import {
  formatInstantDateTime,
  toInstantInTimeZone,
  toLocalDateTimeInput,
} from "@/lib/tournaments/datetime";
import { timeZoneForRegion } from "@/lib/tournaments/venues";
import { errorAttributes } from "@/lib/forms/first-error";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import {
  hasFeesErrors,
  validateFees,
  type ErrorKey,
  type FeesErrors,
} from "../feesValidation";
import {
  organizerReceivesCents,
  commissionCents,
} from "@/lib/commission/amounts";
import { formatRate } from "@/lib/commission/rate";
import { useCommissionTerms } from "../useCommissionTerms";

const NO_ERRORS: FeesErrors = { tiers: {} };

const HINTS = {
  titled_players: "titledHint",
  rating_based: "ratingHint",
  age_based: "ageHint",
  nationality: "nationalityHint",
  oku: "okuHint",
} as const satisfies Record<TierType, string>;

const TO_ERRORS: readonly (ErrorKey | undefined)[] = [
  "ratingToRequired",
  "ratingOrder",
  "ageToRequired",
  "ageOrder",
];

function fmtRM(val: number): string {
  return `RM ${val.toFixed(2)}`;
}

function NetBreakdown({
  feeCents,
  rate,
  minCents,
}: {
  feeCents: number;
  rate: number | null;
  minCents: number;
}) {
  const t = useTranslations("Wizard.fees");
  if (rate === null) return null;
  const isFree = feeCents === 0;

  return (
    <div
      data-testid="net-breakdown"
      className="bg-bg-base border-border mt-3 flex flex-wrap items-center gap-5 rounded-md border px-3.5 py-2.5"
    >
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          {t("playerPays")}
        </span>
        <span className="font-lato text-text-body text-sm tabular-nums">
          {isFree ? t("free") : fmtRM(feeCents / 100)}
        </span>
      </div>
      <span className="text-text-disabled text-sm">−</span>
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          {t("commission", { rate: formatRate(rate) })}
        </span>
        <span className="font-lato text-text-body text-sm tabular-nums">
          {fmtRM(commissionCents(feeCents, rate, minCents) / 100)}
        </span>
      </div>
      <span className="text-text-disabled text-sm">=</span>
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          {t("youReceive")}
        </span>
        <span
          className={`font-lato text-sm font-semibold tabular-nums ${
            isFree ? "text-success" : "text-gold-bright"
          }`}
        >
          {fmtRM(organizerReceivesCents(feeCents, rate, minCents) / 100)}
        </span>
      </div>
    </div>
  );
}

function PriceTable({
  prices,
  rate,
  minCents,
}: {
  prices: PeriodPrice[];
  rate: number | null;
  minCents: number;
}) {
  const t = useTranslations("Wizard.fees");
  const heading =
    "font-cinzel text-text-muted pb-1.5 pl-3 text-right align-bottom text-[10px] font-normal tracking-widest uppercase";
  const cell = "font-lato py-1 pl-3 text-right text-sm tabular-nums";

  return (
    <div className="bg-bg-base border-border mt-3 rounded-md border px-3.5 py-2.5 sm:w-fit">
      <table data-testid="price-table" className="w-full border-collapse">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">{t("price")}</span>
            </th>
            <th scope="col" className={heading}>
              {t("playerPays")}
            </th>
            {rate !== null && (
              <>
                <th scope="col" className={heading}>
                  {t("commission", { rate: formatRate(rate) })}
                </th>
                <th scope="col" className={heading}>
                  {t("youReceive")}
                </th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {prices.map(({ period, cents }) => (
            <tr key={period}>
              <th
                scope="row"
                className="font-lato text-text-muted py-1 text-left text-sm font-normal"
              >
                {t(`period.${period}`)}
              </th>
              <td className={`${cell} text-text-body`}>{fmtRM(cents / 100)}</td>
              {rate !== null && (
                <>
                  <td className={`${cell} text-text-body`}>
                    {fmtRM(commissionCents(cents, rate, minCents) / 100)}
                  </td>
                  <td className={`${cell} text-gold-bright font-semibold`}>
                    {fmtRM(organizerReceivesCents(cents, rate, minCents) / 100)}
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PriceBreakdown({
  data,
  tier,
  rate,
  minCents,
}: {
  data: FeesData;
  tier: FeeTier | null;
  rate: number | null;
  minCents: number;
}) {
  const t = useTranslations("Wizard.fees");
  const prices = pricesOf(data, tier);
  if (prices.length > 1) {
    return <PriceTable prices={prices} rate={rate} minCents={minCents} />;
  }
  return (
    <>
      {(data.earlyBird || data.late) && (
        <p className="font-lato text-text-disabled mt-2 text-xs">
          {t("freeNoOffsets")}
        </p>
      )}
      <NetBreakdown
        feeCents={prices[0].cents}
        rate={rate}
        minCents={minCents}
      />
    </>
  );
}

function ErrorHint({ id, error }: { id: string; error?: ErrorKey }) {
  const t = useTranslations("Wizard.fees");
  return error ? (
    <p id={id} className="input-hint error mt-1">
      {t(`errors.${error}`)}
    </p>
  ) : null;
}

function AmountField({
  id,
  label,
  caption,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  caption?: string;
  value: number | "";
  onChange: (v: number | "") => void;
  error?: ErrorKey;
}) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="font-lato text-text-muted text-sm">
          {caption ? `${caption} RM` : "RM"}
        </span>
        <input
          id={id}
          aria-label={label}
          type="number"
          className={`input text-right tabular-nums ${error ? "input-error" : ""}`}
          {...errorAttributes(`${id}-error`, error)}
          style={{ width: "100px" }}
          value={value === "" ? "" : String(value)}
          placeholder="0.00"
          min={0}
          step={0.01}
          onChange={(e) => {
            const raw = e.target.value;
            onChange(raw === "" ? "" : Number(raw));
          }}
        />
      </div>
      <ErrorHint id={`${id}-error`} error={error} />
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="font-lato text-text-body flex cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        className="accent-gold-bright h-4 w-4 cursor-pointer"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

function RangeFields({
  from,
  to,
  fromLabel,
  suffix,
  error,
  errorId,
  onFrom,
  onTo,
}: {
  from: number | "";
  to: number | "";
  fromLabel: string;
  suffix?: string;
  error?: ErrorKey;
  errorId: string;
  onFrom: (value: number | "") => void;
  onTo: (value: number | "") => void;
}) {
  const t = useTranslations("Wizard.fees");
  const toInvalid = TO_ERRORS.includes(error);
  const field = (
    label: string,
    value: number | "",
    change: (value: number | "") => void,
    invalid: boolean,
  ) => (
    <input
      type="number"
      aria-label={label}
      className={`input text-center tabular-nums ${invalid ? "input-error" : ""}`}
      {...errorAttributes(errorId, invalid)}
      style={{ width: "80px" }}
      value={value === "" ? "" : String(value)}
      min={0}
      onChange={(e) =>
        change(e.target.value === "" ? "" : Number(e.target.value))
      }
    />
  );
  return (
    <div className="flex items-center gap-2">
      <span className="font-lato text-text-muted text-sm">{fromLabel}</span>
      {field(fromLabel, from, onFrom, Boolean(error) && !toInvalid)}
      <span className="font-lato text-text-muted text-sm">{t("to")}</span>
      {field(`${fromLabel} … ${t("to")}`, to, onTo, toInvalid)}
      {suffix && (
        <span className="font-lato text-text-disabled text-xs">{suffix}</span>
      )}
    </div>
  );
}

function ConditionFields({
  tier,
  onChange,
  error,
  errorId,
}: {
  tier: FeeTier;
  onChange: (changes: Partial<FeeTier>) => void;
  error?: ErrorKey;
  errorId: string;
}) {
  const t = useTranslations("Wizard.fees");
  switch (tier.type) {
    case "titled_players":
      return (
        <div className="min-w-55 flex-1">
          <p className="font-lato text-text-muted mb-2 text-xs">
            {t("appliesToTitles")}
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {CHESS_TITLES.map((title) => (
              <label
                key={title}
                className="flex cursor-pointer items-center gap-1.5 select-none"
              >
                <input
                  type="checkbox"
                  className="accent-gold-bright h-3.5 w-3.5 cursor-pointer"
                  {...errorAttributes(errorId, error)}
                  checked={tier.titles.includes(title)}
                  onChange={(e) =>
                    onChange({
                      titles: e.target.checked
                        ? [...tier.titles, title]
                        : tier.titles.filter((other) => other !== title),
                    })
                  }
                />
                <span className="font-cinzel text-text-secondary text-xs font-semibold">
                  {title}
                </span>
              </label>
            ))}
          </div>
        </div>
      );
    case "rating_based":
      return (
        <RangeFields
          from={tier.ratingFrom}
          to={tier.ratingTo}
          fromLabel={t("ratingFrom")}
          error={error}
          errorId={errorId}
          onFrom={(ratingFrom) => onChange({ ratingFrom })}
          onTo={(ratingTo) => onChange({ ratingTo })}
        />
      );
    case "age_based":
      return (
        <RangeFields
          from={tier.ageFrom}
          to={tier.ageTo}
          fromLabel={t("ageFrom")}
          suffix={t("yearsOld")}
          error={error}
          errorId={errorId}
          onFrom={(ageFrom) => onChange({ ageFrom })}
          onTo={(ageTo) => onChange({ ageTo })}
        />
      );
    case "nationality":
      return (
        <div className="min-w-55">
          <CountryDropdown
            placeholder={t("selectCountry")}
            defaultValue={tier.nationality || undefined}
            onChange={(country) => onChange({ nationality: country.alpha2 })}
            {...errorAttributes(errorId, error)}
          />
        </div>
      );
    case "oku":
      return null;
  }
}

function TierCard({
  label,
  onRemove,
  children,
}: {
  label: string;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("Wizard.fees");
  return (
    <div className="bg-bg-raised border-border rounded-lg border p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-cinzel text-text-primary text-sm font-semibold">
          {label}
        </span>
        <button
          type="button"
          aria-label={t("removeTier", { label })}
          className="border-border text-text-muted hover:text-danger hover:border-danger-border flex cursor-pointer items-center justify-center rounded-md border bg-transparent transition duration-200"
          style={{ width: "28px", height: "28px", flexShrink: 0 }}
          onClick={onRemove}
        >
          ×
        </button>
      </div>
      {children}
    </div>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-cinzel text-gold-muted border-border mt-0 mb-1 border-t pt-4 text-xs font-bold tracking-widest uppercase">
      {children}
    </h3>
  );
}

export default function FeesStep() {
  const t = useTranslations("Wizard.fees");
  const tWizard = useTranslations("Wizard");
  const locale = useLocale();
  const describeTerms = useCommissionTerms();
  const {
    feesData,
    setFeesData,
    goNext,
    registerStepHandler,
    isLocked,
    commission,
    formatData,
    basicInfoData,
  } = useTournamentWizard();
  const { registrationDeadline } = formatData;
  const timeZone = timeZoneForRegion(
    basicInfoData.venueCountry,
    basicInfoData.venueState,
  );
  const rate = commission?.rate ?? null;
  const minCents = commission?.minCents ?? 0;
  const locked = isLocked("entry_fees");

  const [form, setForm] = useState<FeesData>(feesData);
  const [lateStartInput, setLateStartInput] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { earlyBird, late, sameOffsets } = form;

  const errors = showErrors
    ? validateFees(form, { timeZone, registrationDeadline })
    : NO_ERRORS;

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }
    if (dropdownOpen) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownOpen]);

  const availableTypes = TIER_TYPES.filter(
    (type) => type !== "oku" || !form.tiers.some((tier) => tier.type === "oku"),
  );

  const patch = (changes: Partial<FeesData>) =>
    setForm((f) => ({ ...f, ...changes }));

  const sharedOffsets = {
    earlyBirdDiscount: earlyBird?.discount ?? "",
    lateFee: late?.fee ?? "",
  } as const;

  const addTier = (type: TierType) => {
    patch({ tiers: [...form.tiers, { ...blankTier(type), ...sharedOffsets }] });
    setDropdownOpen(false);
  };

  const removeTier = (id: string) =>
    patch({ tiers: form.tiers.filter((tier) => tier.id !== id) });

  const updateTier = (id: string, changes: Partial<FeeTier>) =>
    setForm((f) => ({
      ...f,
      tiers: f.tiers.map((tier) =>
        tier.id === id ? { ...tier, ...changes } : tier,
      ),
    }));

  const setSameOffsets = (same: boolean) =>
    patch({
      sameOffsets: same,
      tiers: same
        ? form.tiers
        : form.tiers.map((tier) => ({ ...tier, ...sharedOffsets })),
    });

  const attemptNext = useCallback(async () => {
    if (locked) {
      goNext();
      return;
    }
    setShowErrors(true);
    const found = validateFees(form, { timeZone, registrationDeadline });
    if (hasFeesErrors(found)) return;
    setFeesData(form);
    goNext();
  }, [
    form,
    locked,
    setShowErrors,
    setFeesData,
    goNext,
    timeZone,
    registrationDeadline,
  ]);

  useEffect(() => {
    registerStepHandler(2, attemptNext);
  }, [registerStepHandler, attemptNext]);

  const deadline = registrationDeadline
    ? toInstantInTimeZone(registrationDeadline, timeZone)
    : null;
  const lateWindow = {
    from: lateFrom(deadline, LATE_START_WINDOW_HOURS.earliest),
    to: lateFrom(deadline, LATE_START_WINDOW_HOURS.latest),
  };
  const setLateStart = (value: string) => {
    if (!late) return;
    setLateStartInput(value);
    patch({
      late: {
        ...late,
        hoursBefore: value
          ? hoursBeforeDeadline(deadline, toInstantInTimeZone(value, timeZone))
          : null,
      },
    });
  };
  const tierLabel = (tier: FeeTier) => {
    const alike = form.tiers.filter((other) => other.type === tier.type);
    const label = tWizard(`tierTypes.${tier.type}`);
    return alike.length > 1 ? `${label} ${alike.indexOf(tier) + 1}` : label;
  };

  return (
    <LockedFieldset locked={locked}>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">{t("intro")}</p>

      <div className="bg-bg-raised border-border mb-5 flex items-start gap-2.5 rounded-md border px-3.5 py-3">
        <span className="shrink-0 text-base leading-snug">ℹ️</span>
        <div className="font-lato text-text-muted text-xs leading-relaxed">
          <p>
            {rate === null
              ? t("commissionBanner")
              : t.rich("commissionBannerRate", {
                  rate: formatRate(rate),
                  strong: (chunks) => (
                    <strong className="text-text-secondary font-semibold">
                      {chunks}
                    </strong>
                  ),
                })}
          </p>
          {commission &&
            describeTerms(commission).map((line) => <p key={line}>{line}</p>)}
        </div>
      </div>

      <h3 className="font-cinzel text-gold-muted mb-3 text-xs font-bold tracking-widest uppercase">
        {t("standardFee")}
      </h3>
      <div className="bg-bg-raised border-border mb-6 rounded-lg border p-4">
        <div className="mb-1.5 flex flex-wrap items-center gap-3">
          <span
            className="font-cinzel text-text-secondary text-sm font-semibold"
            style={{ minWidth: "90px" }}
          >
            {t("standard")}
          </span>
          <AmountField
            id="standard-fee"
            label={t("standardFee")}
            value={form.standardFee}
            onChange={(standardFee) => patch({ standardFee })}
            error={errors.standardFee}
          />
        </div>
        <p className="font-lato text-text-disabled text-xs">
          {t("standardHint")}
        </p>

        <div className="border-border mt-4 flex flex-col gap-3 border-t pt-4">
          <Toggle
            label={t("earlyBirdToggle")}
            checked={earlyBird !== null}
            onChange={(on) =>
              patch({ earlyBird: on ? { discount: "", until: "" } : null })
            }
          />
          {earlyBird && (
            <div className="ml-6 flex flex-wrap items-start gap-x-6 gap-y-3">
              <AmountField
                id="early-bird-discount"
                label={t("discount")}
                caption={`${t("discount")} −`}
                value={earlyBird.discount}
                onChange={(discount) =>
                  patch({ earlyBird: { ...earlyBird, discount } })
                }
                error={errors.discount}
              />
              <div>
                <label className="font-lato text-text-muted flex items-center gap-2 text-sm">
                  {t("earlyBirdEnd")}
                  <input
                    type="datetime-local"
                    className={`input ${errors.earlyBirdEnd ? "input-error" : ""}`}
                    {...errorAttributes(
                      "early-bird-end-error",
                      !!errors.earlyBirdEnd,
                    )}
                    value={earlyBird.until}
                    max={registrationDeadline || undefined}
                    onChange={(e) =>
                      patch({
                        earlyBird: { ...earlyBird, until: e.target.value },
                      })
                    }
                  />
                </label>
                <ErrorHint
                  id="early-bird-end-error"
                  error={errors.earlyBirdEnd}
                />
              </div>
            </div>
          )}

          <Toggle
            label={t("lateToggle")}
            checked={late !== null}
            onChange={(on) => {
              setLateStartInput(null);
              patch({
                late: on
                  ? { fee: "", hoursBefore: DEFAULT_LATE_START_HOURS }
                  : null,
              });
            }}
          />
          {late && (
            <div className="ml-6 flex flex-wrap items-start gap-x-6 gap-y-3">
              <AmountField
                id="late-fee"
                label={t("lateFee")}
                caption={`${t("lateFee")} +`}
                value={late.fee}
                onChange={(fee) => patch({ late: { ...late, fee } })}
                error={errors.lateFee}
              />
              <div>
                <label className="font-lato text-text-muted flex items-center gap-2 text-sm">
                  {t("lateStart")}
                  <input
                    type="datetime-local"
                    className={`input ${errors.lateStart ? "input-error" : ""}`}
                    {...errorAttributes("late-start-error", !!errors.lateStart)}
                    value={
                      lateStartInput ??
                      toLocalDateTimeInput(
                        lateStartOf(late, deadline),
                        timeZone,
                      )
                    }
                    min={
                      toLocalDateTimeInput(lateWindow.from, timeZone) ||
                      undefined
                    }
                    max={
                      toLocalDateTimeInput(lateWindow.to, timeZone) || undefined
                    }
                    disabled={deadline === null || !!late.startedAt}
                    onChange={(e) => setLateStart(e.target.value)}
                  />
                </label>
                {late.startedAt && (
                  <p className="font-lato text-text-disabled mt-1 text-xs">
                    {t("lateStarted")}
                  </p>
                )}
                {!late.startedAt && lateWindow.from && lateWindow.to && (
                  <p className="font-lato text-text-disabled mt-1 text-xs">
                    {t("lateStartHint", {
                      from: formatInstantDateTime(
                        lateWindow.from,
                        timeZone,
                        locale,
                      ),
                      to: formatInstantDateTime(
                        lateWindow.to,
                        timeZone,
                        locale,
                      ),
                    })}
                  </p>
                )}
                <ErrorHint
                  id="late-start-error"
                  error={deadline === null ? "deadlineFirst" : errors.lateStart}
                />
              </div>
            </div>
          )}
        </div>

        <PriceBreakdown
          data={form}
          tier={null}
          rate={rate}
          minCents={minCents}
        />
      </div>

      <SectionHeader>{t("additional")}</SectionHeader>
      <p className="font-lato text-text-muted mb-4 text-xs">
        {t("additionalHint")}
      </p>

      {(earlyBird || late) && (
        <div className="mb-4">
          <Toggle
            label={t("sameOffsets")}
            checked={sameOffsets}
            onChange={setSameOffsets}
          />
          <p className="font-lato text-text-disabled mt-1 ml-6 text-xs">
            {t("sameOffsetsHint")}
          </p>
        </div>
      )}

      {form.tiers.length > 0 && (
        <div className="mb-4 flex flex-col gap-3">
          {form.tiers.map((tier) => {
            const te = errors.tiers[tier.id] ?? {};
            const conditionError =
              te.titles ?? te.rating ?? te.age ?? te.nationality;
            const label = tierLabel(tier);
            return (
              <TierCard
                key={tier.id}
                label={label}
                onRemove={() => removeTier(tier.id)}
              >
                <div className="mb-1.5 flex flex-wrap items-start gap-3">
                  <AmountField
                    id={`${tier.id}-amount`}
                    label={t("normalFee", { label })}
                    value={tier.amount}
                    onChange={(amount) => updateTier(tier.id, { amount })}
                    error={te.amount}
                  />
                  <div>
                    <ConditionFields
                      tier={tier}
                      onChange={(changes) => updateTier(tier.id, changes)}
                      error={conditionError}
                      errorId={`${tier.id}-condition-error`}
                    />
                    <ErrorHint
                      id={`${tier.id}-condition-error`}
                      error={conditionError}
                    />
                  </div>
                </div>
                <p className="font-lato text-text-disabled text-xs">
                  {t(HINTS[tier.type])}
                </p>
                {!sameOffsets && (earlyBird || late) && (
                  <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-3">
                    {earlyBird && (
                      <AmountField
                        id={`${tier.id}-early-bird-discount`}
                        label={t("tierDiscount", { label })}
                        caption={`${t("discount")} −`}
                        value={tier.earlyBirdDiscount}
                        onChange={(earlyBirdDiscount) =>
                          updateTier(tier.id, { earlyBirdDiscount })
                        }
                        error={te.earlyBirdDiscount}
                      />
                    )}
                    {late && (
                      <AmountField
                        id={`${tier.id}-late-fee`}
                        label={t("tierLateFee", { label })}
                        caption={`${t("lateFee")} +`}
                        value={tier.lateFee}
                        onChange={(lateFee) => updateTier(tier.id, { lateFee })}
                        error={te.lateFee}
                      />
                    )}
                  </div>
                )}
                <PriceBreakdown
                  data={form}
                  tier={tier}
                  rate={rate}
                  minCents={minCents}
                />
              </TierCard>
            );
          })}
        </div>
      )}

      <div className="relative inline-block" ref={dropdownRef}>
        <button
          type="button"
          className="font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200"
          onClick={() => setDropdownOpen((o) => !o)}
        >
          {t("addTier")}
        </button>
        {dropdownOpen && (
          <div
            className="bg-bg-surface border-border absolute top-[calc(100%+4px)] left-0 z-10 min-w-44 rounded-lg border py-1.5"
            style={{ boxShadow: "0 4px 16px rgba(0,0,0,0.4)" }}
          >
            {availableTypes.map((type) => (
              <button
                key={type}
                type="button"
                className="font-lato text-text-body hover:bg-int-gold-bg w-full cursor-pointer border-0 bg-transparent px-3.5 py-2 text-left text-sm transition duration-100"
                onClick={() => addTier(type)}
              >
                {tWizard(`tierTypes.${type}`)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="bg-int-gold-bg border-gold-ghost mt-5 rounded-md border px-3.5 py-3">
        <p className="font-lato text-gold-muted text-xs leading-relaxed">
          {t("tip")}
        </p>
      </div>
    </LockedFieldset>
  );
}
