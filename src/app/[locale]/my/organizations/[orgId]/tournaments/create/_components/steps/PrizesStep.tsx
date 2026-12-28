"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type {
  PrizeCategory,
  PrizeRow,
  PrizesData,
  SpecialPrize,
} from "../../types";
import { useTournamentWizard } from "../TournamentWizardContext";
import { errorAttributes, FORM_ERROR } from "@/lib/forms/first-error";
import LockedFieldset from "../LockedFieldset";
import { newRowId } from "../rowId";
import PrizeItemsFields from "../PrizeItemsFields";
import {
  hasPrizesErrors,
  savedPrizeRows,
  validatePrizes,
  type CategoryErrors,
  type PrizesErrors,
} from "../prizesValidation";

const NO_ERRORS: PrizesErrors = { categories: {}, specialPrizes: {} };

function RemoveButton({
  onClick,
  label,
}: {
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className="border-border text-text-muted hover:text-danger hover:border-danger-border flex shrink-0 cursor-pointer items-center justify-center rounded-md border bg-transparent transition duration-200"
      style={{ width: "32px", height: "32px", fontSize: "16px" }}
      onClick={onClick}
    >
      ×
    </button>
  );
}

function AddRowButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="font-lato text-accent hover:border-accent hover:bg-accent-light border-border cursor-pointer rounded-md border border-dashed bg-transparent px-3.5 py-2 text-sm font-medium transition duration-200"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function OkuCheckbox({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const t = useTranslations("Wizard.prizes");
  return (
    <div className="mt-2">
      <label className="font-lato text-text-secondary flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {t("isOku")}
      </label>
      {checked && <p className="input-hint mt-1">{t("isOkuHint")}</p>}
    </div>
  );
}

function PrizeCategoryBlock({
  category,
  catErrors,
  showErrors,
  kept,
  savedRows,
  onUpdateName,
  onUpdateOku,
  onRemoveCategory,
  onAddPrize,
  onUpdatePrize,
  onRemovePrize,
}: {
  category: PrizeCategory;
  catErrors: CategoryErrors;
  showErrors: boolean;
  kept: boolean;
  savedRows: ReturnType<typeof savedPrizeRows>;
  onUpdateName: (name: string) => void;
  onUpdateOku: (isOku: boolean) => void;
  onRemoveCategory: () => void;
  onAddPrize: () => void;
  onUpdatePrize: (id: string, changes: Partial<PrizeRow>) => void;
  onRemovePrize: (id: string) => void;
}) {
  const t = useTranslations("Wizard.prizes");
  const prizeErrors = catErrors.prizes ?? {};

  return (
    <div className="bg-bg-base border-border mb-3 rounded-lg border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <input
            type="text"
            className={`input font-semibold ${showErrors && catErrors.name ? "input-error" : ""}`}
            {...errorAttributes(`${category.id}-name-error`, catErrors.name)}
            style={{ width: "200px", maxWidth: "100%" }}
            placeholder={t("categoryName")}
            value={category.name}
            disabled={kept}
            onChange={(e) => onUpdateName(e.target.value)}
          />
          {showErrors && catErrors.name && (
            <p
              id={`${category.id}-name-error`}
              className="input-hint error mt-1"
            >
              {t(`errors.${catErrors.name}`)}
            </p>
          )}
          <OkuCheckbox
            checked={category.is_oku ?? false}
            disabled={kept}
            onChange={onUpdateOku}
          />
        </div>
        {!kept && (
          <button
            type="button"
            className="font-lato border-border text-text-muted hover:text-danger hover:border-danger-border shrink-0 cursor-pointer rounded-md border bg-transparent px-3 py-1 text-xs transition duration-200"
            onClick={onRemoveCategory}
          >
            {t("remove")}
          </button>
        )}
      </div>

      <div className="mb-3 flex flex-col gap-2">
        {category.prizes.map((row) => {
          const re = prizeErrors[row.id] ?? {};
          const kept = savedRows.get(row.id);
          return (
            <div key={row.id}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <input
                    type="number"
                    className={`input w-full ${showErrors && re.placement ? "input-error" : ""}`}
                    {...errorAttributes(
                      `${row.id}-placement-error`,
                      re.placement,
                    )}
                    placeholder={t("placement")}
                    min={1}
                    step={1}
                    value={row.placement === "" ? "" : String(row.placement)}
                    disabled={Boolean(kept)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      onUpdatePrize(row.id, {
                        placement: raw === "" ? "" : Number(raw),
                      });
                    }}
                  />
                  {showErrors && re.placement && (
                    <p
                      id={`${row.id}-placement-error`}
                      className="input-hint error mt-0.5"
                    >
                      {t(`errors.${re.placement}`)}
                    </p>
                  )}
                </div>
                <div style={{ width: "130px", flexShrink: 0 }}>
                  <div className="flex items-center gap-1.5">
                    <span className="font-lato text-text-muted shrink-0 text-sm">
                      RM
                    </span>
                    <input
                      type="number"
                      className={`input w-full text-right tabular-nums ${showErrors && re.amount ? "input-error" : ""}`}
                      {...errorAttributes(`${row.id}-amount-error`, re.amount)}
                      placeholder="0"
                      min={Number(kept?.amount ?? 0)}
                      value={row.amount === "" ? "" : String(row.amount)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        onUpdatePrize(row.id, {
                          amount: raw === "" ? "" : Number(raw),
                        });
                      }}
                    />
                  </div>
                  {showErrors && re.amount && (
                    <p
                      id={`${row.id}-amount-error`}
                      className="input-hint error mt-0.5"
                    >
                      {t(`errors.${re.amount}`)}
                    </p>
                  )}
                </div>
                {!kept && (
                  <RemoveButton
                    onClick={() => onRemovePrize(row.id)}
                    label={t("removePrizeRow")}
                  />
                )}
              </div>
              <PrizeItemsFields
                items={row.items}
                description={row.description}
                keptItems={kept?.items}
                error={showErrors ? re.description : undefined}
                onChange={(changes) => onUpdatePrize(row.id, changes)}
              />
            </div>
          );
        })}
      </div>

      {showErrors && catErrors.empty && (
        <p {...FORM_ERROR} className="input-hint error mb-2">
          {t(`errors.${catErrors.empty}`)}
        </p>
      )}
      <AddRowButton onClick={onAddPrize}>{t("addPrize")}</AddRowButton>
    </div>
  );
}

export default function PrizesStep() {
  const {
    prizesData,
    setPrizesData,
    goNext,
    registerStepHandler,
    isLocked,
    savedPrizes,
  } = useTournamentWizard();
  const savedRows = savedPrizeRows(savedPrizes);
  const isKeptCategory = (id: string) =>
    savedPrizes?.categories.some((c) => c.id === id) ?? false;
  const t = useTranslations("Wizard.prizes");
  const locked = isLocked("prizes");

  // WizardShell only mounts steps after the context has hydrated, so the
  // context value is already the restored one here.
  const [form, setForm] = useState<PrizesData>(prizesData);
  const [showErrors, setShowErrors] = useState(false);

  // Errors are derived from the form — no need to mirror them into state.
  const errors = showErrors ? validatePrizes(form, savedPrizes) : NO_ERRORS;

  // ── Category helpers ──────────────────────────────────────

  const addCategory = () => {
    const newCat: PrizeCategory = {
      id: newRowId(),
      name: "",
      prizes: [{ id: newRowId(), placement: 1, amount: "" }],
    };
    setForm((f) => ({ ...f, categories: [...f.categories, newCat] }));
  };

  const removeCategory = (catId: string) => {
    setForm((f) => ({
      ...f,
      categories: f.categories.filter((c) => c.id !== catId),
    }));
  };

  const updateCategory = (
    catId: string,
    changes: Pick<Partial<PrizeCategory>, "name" | "is_oku">,
  ) => {
    setForm((f) => ({
      ...f,
      categories: f.categories.map((c) =>
        c.id === catId ? { ...c, ...changes } : c,
      ),
    }));
  };

  const addPrize = (catId: string) => {
    setForm((f) => ({
      ...f,
      categories: f.categories.map((c) => {
        if (c.id !== catId) return c;
        const next =
          Math.max(
            0,
            ...c.prizes.map((r) => (r.placement === "" ? 0 : r.placement)),
          ) + 1;
        const newRow: PrizeRow = {
          id: newRowId(),
          placement: next,
          amount: "",
        };
        return { ...c, prizes: [...c.prizes, newRow] };
      }),
    }));
  };

  const removePrize = (catId: string, rowId: string) => {
    setForm((f) => ({
      ...f,
      categories: f.categories.map((c) =>
        c.id === catId
          ? { ...c, prizes: c.prizes.filter((r) => r.id !== rowId) }
          : c,
      ),
    }));
  };

  const updatePrize = (
    catId: string,
    rowId: string,
    changes: Partial<PrizeRow>,
  ) => {
    setForm((f) => ({
      ...f,
      categories: f.categories.map((c) =>
        c.id === catId
          ? {
              ...c,
              prizes: c.prizes.map((r) =>
                r.id === rowId ? { ...r, ...changes } : r,
              ),
            }
          : c,
      ),
    }));
  };

  // ── Special prize helpers ─────────────────────────────────

  const addSpecialPrize = () => {
    const newSp: SpecialPrize = {
      id: newRowId(),
      name: "",
      amount: "",
    };
    setForm((f) => ({ ...f, specialPrizes: [...f.specialPrizes, newSp] }));
  };

  const removeSpecialPrize = (id: string) => {
    setForm((f) => ({
      ...f,
      specialPrizes: f.specialPrizes.filter((sp) => sp.id !== id),
    }));
  };

  const updateSpecialPrize = (id: string, changes: Partial<SpecialPrize>) => {
    setForm((f) => ({
      ...f,
      specialPrizes: f.specialPrizes.map((sp) =>
        sp.id === id ? { ...sp, ...changes } : sp,
      ),
    }));
  };

  // ── Validation + step handler ─────────────────────────────

  const attemptNext = useCallback(async () => {
    // Nothing here can change, so there's nothing to check or to keep.
    if (locked) {
      goNext();
      return;
    }
    setShowErrors(true);
    const fieldErrors = validatePrizes(form, savedPrizes);
    if (hasPrizesErrors(fieldErrors)) return;
    setPrizesData(form);
    goNext();
  }, [form, savedPrizes, locked, setPrizesData, goNext]);

  useEffect(() => {
    registerStepHandler(3, attemptNext);
  }, [registerStepHandler, attemptNext]);

  // ── Render ────────────────────────────────────────────────

  return (
    <LockedFieldset locked={locked}>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">
        {t(savedPrizes ? "introPaid" : "intro")}
      </p>

      {/* Prize Categories */}
      {form.categories.map((cat) => {
        const catErrors = errors.categories[cat.id] ?? {};
        return (
          <PrizeCategoryBlock
            key={cat.id}
            category={cat}
            catErrors={catErrors}
            showErrors={showErrors}
            kept={isKeptCategory(cat.id)}
            savedRows={savedRows}
            onUpdateName={(name) => updateCategory(cat.id, { name })}
            onUpdateOku={(is_oku) => updateCategory(cat.id, { is_oku })}
            onRemoveCategory={() => removeCategory(cat.id)}
            onAddPrize={() => addPrize(cat.id)}
            onUpdatePrize={(rowId, changes) =>
              updatePrize(cat.id, rowId, changes)
            }
            onRemovePrize={(rowId) => removePrize(cat.id, rowId)}
          />
        );
      })}

      <AddRowButton onClick={addCategory}>{t("addCategory")}</AddRowButton>

      {/* Special Prizes */}
      <h3 className="font-cinzel text-gold-muted border-border mt-6 mb-3 border-t pt-4 text-xs font-bold tracking-widest uppercase">
        {t("special")}
      </h3>
      <p className="font-lato text-text-muted mb-4 text-xs">
        {t("specialHint")}
      </p>

      {showErrors && errors.structure && (
        <p {...FORM_ERROR} className="input-hint error mb-4">
          {t(`errors.${errors.structure}`)}
        </p>
      )}

      {form.specialPrizes.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {form.specialPrizes.map((sp) => {
            const se = errors.specialPrizes[sp.id] ?? {};
            const kept = savedRows.get(sp.id);
            return (
              <div
                key={sp.id}
                className="bg-bg-base border-border rounded-lg border p-3"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <input
                      type="text"
                      className={`input w-full ${showErrors && se.name ? "input-error" : ""}`}
                      {...errorAttributes(`${sp.id}-name-error`, se.name)}
                      placeholder={t("specialName")}
                      value={sp.name}
                      disabled={Boolean(kept)}
                      onChange={(e) =>
                        updateSpecialPrize(sp.id, { name: e.target.value })
                      }
                    />
                    {showErrors && se.name && (
                      <p
                        id={`${sp.id}-name-error`}
                        className="input-hint error mt-0.5"
                      >
                        {t(`errors.${se.name}`)}
                      </p>
                    )}
                  </div>
                  <div style={{ width: "130px", flexShrink: 0 }}>
                    <div className="flex items-center gap-1.5">
                      <span className="font-lato text-text-muted shrink-0 text-sm">
                        RM
                      </span>
                      <input
                        type="number"
                        className={`input w-full text-right tabular-nums ${showErrors && se.amount ? "input-error" : ""}`}
                        {...errorAttributes(`${sp.id}-amount-error`, se.amount)}
                        placeholder="0"
                        min={Number(kept?.amount ?? 0)}
                        value={sp.amount === "" ? "" : String(sp.amount)}
                        onChange={(e) => {
                          const raw = e.target.value;
                          updateSpecialPrize(sp.id, {
                            amount: raw === "" ? "" : Number(raw),
                          });
                        }}
                      />
                    </div>
                    {showErrors && se.amount && (
                      <p
                        id={`${sp.id}-amount-error`}
                        className="input-hint error mt-0.5"
                      >
                        {t(`errors.${se.amount}`)}
                      </p>
                    )}
                  </div>
                  {!kept && (
                    <RemoveButton
                      onClick={() => removeSpecialPrize(sp.id)}
                      label={t("removeSpecial")}
                    />
                  )}
                </div>
                <PrizeItemsFields
                  items={sp.items}
                  description={sp.description}
                  keptItems={kept?.items}
                  error={showErrors ? se.description : undefined}
                  onChange={(changes) => updateSpecialPrize(sp.id, changes)}
                />
                <OkuCheckbox
                  checked={sp.is_oku ?? false}
                  disabled={Boolean(kept)}
                  onChange={(is_oku) => updateSpecialPrize(sp.id, { is_oku })}
                />
              </div>
            );
          })}
        </div>
      )}

      <AddRowButton onClick={addSpecialPrize}>{t("addSpecial")}</AddRowButton>
    </LockedFieldset>
  );
}
