"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FeesData, FeeTier, TierType } from "../../types";
import { useTournamentWizard } from "../TournamentWizardContext";
import LockedFieldset from "../LockedFieldset";
import { TIER_LABELS, TIER_TYPES } from "../entryFees";
import {
  organizerReceivesCents,
  commissionCents,
} from "@/lib/commission/amounts";
import { formatRate } from "@/lib/commission/rate";
import { describeTerms } from "@/lib/commission/terms";

const CHESS_TITLES = ["GM", "IM", "FM", "WGM", "WIM", "WFM", "CM", "WCM", "NM"];

type TierErrors = Partial<{
  amount: string;
  validUntil: string;
  titles: string;
  ratingFrom: string;
  ratingTo: string;
  ageFrom: string;
  ageTo: string;
}>;

// Keyed by tier type — a tournament can hold at most one tier of each.
type FeesErrors = {
  standardFee?: string;
  tiers: Partial<Record<TierType, TierErrors>>;
};

const NO_ERRORS: FeesErrors = { tiers: {} };

function numAmt(v: number | ""): number {
  return v === "" ? 0 : Number(v);
}

function fmtRM(val: number): string {
  return `RM ${val.toFixed(2)}`;
}

function validate(data: FeesData): FeesErrors {
  const errors: FeesErrors = { tiers: {} };

  if (data.standardFee === "") {
    errors.standardFee = "Standard fee is required.";
  } else if (Number(data.standardFee) < 0) {
    errors.standardFee = "Fee cannot be negative.";
  }

  for (const tier of data.tiers) {
    const te: TierErrors = {};

    if (tier.amount === "") {
      te.amount = "Fee amount is required.";
    } else if (Number(tier.amount) < 0) {
      te.amount = "Fee cannot be negative.";
    }

    if (tier.type === "early_bird") {
      if (!tier.validUntil) te.validUntil = "Valid-until date is required.";
    } else if (tier.type === "titled_players") {
      if (tier.titles.length === 0) te.titles = "Select at least one title.";
    } else if (tier.type === "rating_based") {
      if (tier.ratingFrom === "") {
        te.ratingFrom = "Rating from is required.";
      } else if (Number(tier.ratingFrom) < 0) {
        te.ratingFrom = "Must be 0 or above.";
      }
      if (tier.ratingTo === "") {
        te.ratingTo = "Rating to is required.";
      } else if (
        typeof tier.ratingFrom === "number" &&
        typeof tier.ratingTo === "number" &&
        tier.ratingTo < tier.ratingFrom
      ) {
        te.ratingTo = "Must be ≥ rating from.";
      }
    } else if (tier.type === "age_based") {
      if (tier.ageFrom === "") {
        te.ageFrom = "Age from is required.";
      } else if (Number(tier.ageFrom) < 0) {
        te.ageFrom = "Must be 0 or above.";
      }
      if (tier.ageTo === "") {
        te.ageTo = "Age to is required.";
      } else if (
        typeof tier.ageFrom === "number" &&
        typeof tier.ageTo === "number" &&
        tier.ageTo < tier.ageFrom
      ) {
        te.ageTo = "Must be ≥ age from.";
      }
    }

    if (Object.keys(te).length > 0) {
      errors.tiers[tier.type] = te;
    }
  }

  return errors;
}

function NetBreakdown({
  amount,
  rate,
}: {
  amount: number | "";
  rate: number | null;
}) {
  if (rate === null) return null;
  const feeCents = Math.round(numAmt(amount) * 100);
  const isFree = feeCents === 0;

  return (
    <div
      data-testid="net-breakdown"
      className="bg-bg-base border-border mt-3 flex flex-wrap items-center gap-5 rounded-md border px-3.5 py-2.5"
    >
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          Player pays
        </span>
        <span className="font-lato text-text-body text-sm tabular-nums">
          {isFree ? "Free" : fmtRM(feeCents / 100)}
        </span>
      </div>
      <span className="text-text-disabled text-sm">−</span>
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          Commission ({formatRate(rate)})
        </span>
        <span className="font-lato text-text-body text-sm tabular-nums">
          {fmtRM(commissionCents(feeCents, rate) / 100)}
        </span>
      </div>
      <span className="text-text-disabled text-sm">=</span>
      <div className="flex flex-col gap-0.5">
        <span className="font-cinzel text-text-muted text-[10px] tracking-widest uppercase">
          You receive
        </span>
        <span
          className={`font-lato text-sm font-semibold tabular-nums ${
            isFree ? "text-success" : "text-gold-bright"
          }`}
        >
          {fmtRM(organizerReceivesCents(feeCents, rate) / 100)}
        </span>
      </div>
    </div>
  );
}

function AmountField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: number | "";
  onChange: (v: number | "") => void;
  error?: string;
}) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="font-lato text-text-muted text-sm">RM</span>
        <input
          id={id}
          type="number"
          className={`input text-right tabular-nums ${error ? "input-error" : ""}`}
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
      {error && <p className="input-hint error mt-1">{error}</p>}
    </div>
  );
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
  return (
    <div className="bg-bg-raised border-border rounded-lg border p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-cinzel text-text-primary text-sm font-semibold">
          {label}
        </span>
        <button
          type="button"
          aria-label={`Remove ${label} tier`}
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
  const {
    feesData,
    setFeesData,
    goNext,
    registerStepHandler,
    isLocked,
    commission,
  } = useTournamentWizard();
  const rate = commission?.rate ?? null;
  const locked = isLocked("entry_fees");

  // WizardShell only mounts steps after the context has hydrated, so the
  // context value is already the restored one here.
  const [form, setForm] = useState<FeesData>(feesData);
  const [showErrors, setShowErrors] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Errors are derived from the form — no need to mirror them into state.
  const errors = showErrors ? validate(form) : NO_ERRORS;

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

  const existingTypes = new Set(form.tiers.map((t) => t.type));
  const availableTypes = TIER_TYPES.filter((t) => !existingTypes.has(t));

  const addTier = (type: TierType) => {
    const newTier: FeeTier = {
      type,
      amount: "",
      validUntil: "",
      titles: [],
      ratingFrom: 0,
      ratingTo: "",
      ageFrom: 0,
      ageTo: "",
    };
    setForm((f) => ({ ...f, tiers: [...f.tiers, newTier] }));
    setDropdownOpen(false);
  };

  const removeTier = (type: TierType) => {
    setForm((f) => ({ ...f, tiers: f.tiers.filter((t) => t.type !== type) }));
  };

  const updateTier = (type: TierType, changes: Partial<FeeTier>) => {
    setForm((f) => ({
      ...f,
      tiers: f.tiers.map((t) => (t.type === type ? { ...t, ...changes } : t)),
    }));
  };

  const attemptNext = useCallback(async () => {
    // Nothing here can change, so there's nothing to check or to keep.
    if (locked) {
      goNext();
      return;
    }
    setShowErrors(true);
    const fieldErrors = validate(form);
    const hasErrors =
      !!fieldErrors.standardFee || Object.keys(fieldErrors.tiers).length > 0;
    if (hasErrors) return;
    setFeesData(form);
    goNext();
  }, [form, locked, setFeesData, goNext]);

  useEffect(() => {
    registerStepHandler(2, attemptNext);
  }, [registerStepHandler, attemptNext]);

  return (
    <LockedFieldset locked={locked}>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        Entry Fees
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">
        Set the standard fee, then add optional tiers for early bird, titled
        players, rating-based, or age-based discounts.
      </p>

      {/* Commission info banner */}
      <div className="bg-bg-raised border-border mb-5 flex items-start gap-2.5 rounded-md border px-3.5 py-3">
        <span className="shrink-0 text-base leading-snug">ℹ️</span>
        <div className="font-lato text-text-muted text-xs leading-relaxed">
          <p>
            MY Chess Tour deducts its platform commission
            {rate !== null && (
              <>
                {" of "}
                <strong className="text-text-secondary font-semibold">
                  {formatRate(rate)}
                </strong>
              </>
            )}{" "}
            from each entry fee. Players pay the fee you set, and you receive
            the rest. To keep your margin, raise your fee to cover it.
          </p>
          {commission &&
            describeTerms(commission).map((line) => <p key={line}>{line}</p>)}
        </div>
      </div>

      {/* Standard Fee */}
      <h3 className="font-cinzel text-gold-muted mb-3 text-xs font-bold tracking-widest uppercase">
        Standard Fee
      </h3>
      <div className="bg-bg-raised border-border mb-6 rounded-lg border p-4">
        <div className="mb-1.5 flex flex-wrap items-center gap-3">
          <span
            className="font-cinzel text-text-secondary text-sm font-semibold"
            style={{ minWidth: "90px" }}
          >
            Standard
          </span>
          <AmountField
            id="standard-fee"
            value={form.standardFee}
            onChange={(v) => setForm((f) => ({ ...f, standardFee: v }))}
            error={showErrors ? errors.standardFee : undefined}
          />
        </div>
        <p className="font-lato text-text-disabled text-xs">
          The base entry fee applied to all players by default. This tier cannot
          be removed.
        </p>
        <NetBreakdown amount={form.standardFee} rate={rate} />
      </div>

      {/* Additional Fee Tiers */}
      <SectionHeader>Additional Fee Tiers</SectionHeader>
      <p className="font-lato text-text-muted mb-4 text-xs">
        Optional. Players who qualify will see these options during
        registration.
      </p>

      {form.tiers.length > 0 && (
        <div className="mb-4 flex flex-col gap-3">
          {form.tiers.map((tier) => {
            const te = errors.tiers[tier.type] ?? {};

            if (tier.type === "early_bird") {
              return (
                <TierCard
                  key={tier.type}
                  label={TIER_LABELS[tier.type]}
                  onRemove={() => removeTier(tier.type)}
                >
                  <div className="mb-1.5 flex flex-wrap items-start gap-3">
                    <AmountField
                      id={`${tier.type}-amount`}
                      value={tier.amount}
                      onChange={(v) => updateTier(tier.type, { amount: v })}
                      error={showErrors ? te.amount : undefined}
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-lato text-text-muted text-sm">
                          Valid until
                        </span>
                        <input
                          type="date"
                          className={`input ${showErrors && te.validUntil ? "input-error" : ""}`}
                          value={tier.validUntil}
                          onChange={(e) =>
                            updateTier(tier.type, {
                              validUntil: e.target.value,
                            })
                          }
                        />
                      </div>
                      {showErrors && te.validUntil && (
                        <p className="input-hint error mt-1">{te.validUntil}</p>
                      )}
                    </div>
                  </div>
                  <p className="font-lato text-text-disabled text-xs">
                    Players who register on or before this date will pay this
                    fee instead of the standard fee.
                  </p>
                  <NetBreakdown amount={tier.amount} rate={rate} />
                </TierCard>
              );
            }

            if (tier.type === "titled_players") {
              return (
                <TierCard
                  key={tier.type}
                  label={TIER_LABELS[tier.type]}
                  onRemove={() => removeTier(tier.type)}
                >
                  <div className="mb-3 flex flex-wrap items-start gap-3">
                    <AmountField
                      id={`${tier.type}-amount`}
                      value={tier.amount}
                      onChange={(v) => updateTier(tier.type, { amount: v })}
                      error={showErrors ? te.amount : undefined}
                    />
                    <div className="min-w-55 flex-1">
                      <p className="font-lato text-text-muted mb-2 text-xs">
                        Applies to titles:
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
                              checked={tier.titles.includes(title)}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...tier.titles, title]
                                  : tier.titles.filter((t) => t !== title);
                                updateTier(tier.type, { titles: next });
                              }}
                            />
                            <span className="font-cinzel text-text-secondary text-xs font-semibold">
                              {title}
                            </span>
                          </label>
                        ))}
                      </div>
                      {showErrors && te.titles && (
                        <p className="input-hint error mt-1">{te.titles}</p>
                      )}
                    </div>
                  </div>
                  <NetBreakdown amount={tier.amount} rate={rate} />
                </TierCard>
              );
            }

            if (tier.type === "rating_based") {
              return (
                <TierCard
                  key={tier.type}
                  label={TIER_LABELS[tier.type]}
                  onRemove={() => removeTier(tier.type)}
                >
                  <div className="mb-1.5 flex flex-wrap items-start gap-3">
                    <AmountField
                      id={`${tier.type}-amount`}
                      value={tier.amount}
                      onChange={(v) => updateTier(tier.type, { amount: v })}
                      error={showErrors ? te.amount : undefined}
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-lato text-text-muted text-sm">
                          Rating from
                        </span>
                        <input
                          type="number"
                          className={`input text-center tabular-nums ${showErrors && te.ratingFrom ? "input-error" : ""}`}
                          style={{ width: "80px" }}
                          value={
                            tier.ratingFrom === ""
                              ? ""
                              : String(tier.ratingFrom)
                          }
                          min={0}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateTier(tier.type, {
                              ratingFrom: raw === "" ? "" : Number(raw),
                            });
                          }}
                        />
                        <span className="font-lato text-text-muted text-sm">
                          to
                        </span>
                        <input
                          type="number"
                          className={`input text-center tabular-nums ${showErrors && te.ratingTo ? "input-error" : ""}`}
                          style={{ width: "80px" }}
                          value={
                            tier.ratingTo === "" ? "" : String(tier.ratingTo)
                          }
                          min={0}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateTier(tier.type, {
                              ratingTo: raw === "" ? "" : Number(raw),
                            });
                          }}
                        />
                      </div>
                      {showErrors && (te.ratingFrom ?? te.ratingTo) && (
                        <p className="input-hint error mt-1">
                          {te.ratingFrom ?? te.ratingTo}
                        </p>
                      )}
                    </div>
                  </div>
                  <p className="font-lato text-text-disabled text-xs">
                    Players with a rating within this range will see this fee
                    option.
                  </p>
                  <NetBreakdown amount={tier.amount} rate={rate} />
                </TierCard>
              );
            }

            if (tier.type === "age_based") {
              return (
                <TierCard
                  key={tier.type}
                  label={TIER_LABELS[tier.type]}
                  onRemove={() => removeTier(tier.type)}
                >
                  <div className="mb-1.5 flex flex-wrap items-start gap-3">
                    <AmountField
                      id={`${tier.type}-amount`}
                      value={tier.amount}
                      onChange={(v) => updateTier(tier.type, { amount: v })}
                      error={showErrors ? te.amount : undefined}
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-lato text-text-muted text-sm">
                          Age from
                        </span>
                        <input
                          type="number"
                          className={`input text-center tabular-nums ${showErrors && te.ageFrom ? "input-error" : ""}`}
                          style={{ width: "70px" }}
                          value={
                            tier.ageFrom === "" ? "" : String(tier.ageFrom)
                          }
                          min={0}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateTier(tier.type, {
                              ageFrom: raw === "" ? "" : Number(raw),
                            });
                          }}
                        />
                        <span className="font-lato text-text-muted text-sm">
                          to
                        </span>
                        <input
                          type="number"
                          className={`input text-center tabular-nums ${showErrors && te.ageTo ? "input-error" : ""}`}
                          style={{ width: "70px" }}
                          value={tier.ageTo === "" ? "" : String(tier.ageTo)}
                          min={0}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateTier(tier.type, {
                              ageTo: raw === "" ? "" : Number(raw),
                            });
                          }}
                        />
                        <span className="font-lato text-text-disabled text-xs">
                          years old
                        </span>
                      </div>
                      {showErrors && (te.ageFrom ?? te.ageTo) && (
                        <p className="input-hint error mt-1">
                          {te.ageFrom ?? te.ageTo}
                        </p>
                      )}
                    </div>
                  </div>
                  <p className="font-lato text-text-disabled text-xs">
                    Players within this age range will see this fee option.
                  </p>
                  <NetBreakdown amount={tier.amount} rate={rate} />
                </TierCard>
              );
            }

            return null;
          })}
        </div>
      )}

      {/* Add Fee Tier dropdown */}
      {availableTypes.length > 0 && (
        <div className="relative inline-block" ref={dropdownRef}>
          <button
            type="button"
            className="font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200"
            onClick={() => setDropdownOpen((o) => !o)}
          >
            + Add Fee Tier
          </button>
          {dropdownOpen && (
            <div
              className="bg-bg-surface border-border absolute top-[calc(100%+4px)] left-0 z-10 min-w-44 rounded-lg border py-1.5"
              style={{ boxShadow: "0 4px 16px rgba(0,0,0,0.4)" }}
            >
              {availableTypes.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="font-lato text-text-body hover:bg-int-gold-bg w-full cursor-pointer border-0 bg-transparent px-3.5 py-2 text-left text-sm transition duration-100"
                  onClick={() => addTier(t)}
                >
                  {TIER_LABELS[t]}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tip */}
      <div className="bg-int-gold-bg border-gold-ghost mt-5 rounded-md border px-3.5 py-3">
        <p className="font-lato text-gold-muted text-xs leading-relaxed">
          💡 Players will see the fee tiers they qualify for during
          registration. The breakdown updates automatically as you change
          amounts.
        </p>
      </div>
    </LockedFieldset>
  );
}
