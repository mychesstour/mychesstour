"use client";

import { useRef, useEffect, useState } from "react";
import { useTranslations } from "next-intl";

interface MultiSelectProps {
  label: string;
  options: Array<{ value: string; label: string }>;
  selected: string[];
  onChange: (values: string[]) => void;
  multiColumn?: boolean;
}

function MultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
  multiColumn = false,
}: MultiSelectProps) {
  const t = useTranslations("Tournaments");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  function toggle(value: string) {
    onChange(
      selected.includes(value)
        ? selected.filter((v) => v !== value)
        : [...selected, value],
    );
  }

  const hasSelection = selected.length > 0;
  const displayLabel = hasSelection
    ? selected.length <= 2
      ? options
          .filter((o) => selected.includes(o.value))
          .map((o) => o.label)
          .join(", ")
      : t("selectedCount", { label, count: selected.length })
    : label;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={
          hasSelection ? "filter-btn filter-btn--active" : "filter-btn"
        }
      >
        {displayLabel}
      </button>

      {open && (
        <div
          className={
            multiColumn ? "filter-panel grid grid-cols-2" : "filter-panel"
          }
        >
          {options.map((opt) => (
            <label key={opt.value} className="filter-checkbox-item">
              <input
                type="checkbox"
                checked={selected.includes(opt.value)}
                onChange={() => toggle(opt.value)}
                className="accent-gold-bright size-3.75 shrink-0"
              />
              {opt.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────

const FORMATS = ["rapid", "blitz", "classical"] as const;

const DATES = [
  { value: "any", key: "anyDate" },
  { value: "this-week", key: "thisWeek" },
  { value: "this-month", key: "thisMonth" },
  { value: "next-month", key: "nextMonth" },
] as const;

interface FilterBarProps {
  search: string;
  onSearchChange: (v: string) => void;
  formats: string[];
  onFormatsChange: (v: string[]) => void;
  states: string[];
  onStatesChange: (v: string[]) => void;
  ratings: string[];
  onRatingsChange: (v: string[]) => void;
  dateFilter: string;
  onDateFilterChange: (v: string) => void;
  allStates: string[];
}

export default function FilterBar({
  search,
  onSearchChange,
  formats,
  onFormatsChange,
  states,
  onStatesChange,
  ratings,
  onRatingsChange,
  dateFilter,
  onDateFilterChange,
  allStates,
}: FilterBarProps) {
  const t = useTranslations("Tournaments");
  const tChess = useTranslations("Chess");
  const formatOptions = FORMATS.map((value) => ({
    value,
    label: tChess(`format.${value}`),
  }));
  const ratingOptions = [
    { value: "fide", label: tChess("fideRated") },
    { value: "national", label: tChess("nationalRated") },
    { value: "unrated", label: tChess("unrated") },
  ];
  const stateOptions = allStates.map((s) => ({ value: s, label: s }));
  const hasActiveFilters =
    !!search ||
    formats.length > 0 ||
    states.length > 0 ||
    ratings.length > 0 ||
    dateFilter !== "any";

  function handleReset() {
    onSearchChange("");
    onFormatsChange([]);
    onStatesChange([]);
    onRatingsChange([]);
    onDateFilterChange("any");
  }

  return (
    <div className="bg-bg-surface border-border border-b py-4">
      <div className="mx-auto max-w-300 px-10">
        {/* Search */}
        <input
          id="search-tournaments"
          type="text"
          placeholder={t("search")}
          aria-label={t("searchLabel")}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          className="input"
        />

        {/* Filter row */}
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <MultiSelectDropdown
            label={t("timeControl")}
            options={formatOptions}
            selected={formats}
            onChange={onFormatsChange}
          />
          <MultiSelectDropdown
            label={t("state")}
            options={stateOptions}
            selected={states}
            onChange={onStatesChange}
            multiColumn
          />
          <MultiSelectDropdown
            label={t("rating")}
            options={ratingOptions}
            selected={ratings}
            onChange={onRatingsChange}
          />

          <select
            id="date-filter"
            value={dateFilter}
            onChange={(e) => onDateFilterChange(e.target.value)}
            aria-label={t("dateFilter")}
            className={
              dateFilter !== "any"
                ? "filter-btn filter-btn--active"
                : "filter-btn"
            }
          >
            {DATES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.key)}
              </option>
            ))}
          </select>

          <div className="flex-1" />

          {hasActiveFilters && (
            <button onClick={handleReset} className="filter-clear-btn">
              {t("clearFilters")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
