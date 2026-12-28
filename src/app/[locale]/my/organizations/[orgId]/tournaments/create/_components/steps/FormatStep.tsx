"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type messages from "@/i18n/messages/en.json";
import type { FormatData, Restriction, RestrictionKind } from "../../types";
import { useTournamentWizard } from "../TournamentWizardContext";
import LockedFieldset from "../LockedFieldset";
import ScheduleEditor from "../ScheduleEditor";
import { latestDeadline, scheduleRowErrors } from "../schedule";
import { newRowId } from "../rowId";
import { RESTRICTION_KINDS } from "../restrictions";
import { useFormatLabel } from "@/app/[locale]/tournaments/_components/useFormatLabel";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import {
  formatCalendarDate,
  getTodayInTimeZone,
} from "@/lib/tournaments/datetime";
import {
  AGE_CUTOFFS,
  ageCountingOf,
  earliestBirthDate,
} from "@/lib/tournaments/age-cutoff";
import { errorAttributes } from "@/lib/forms/first-error";
import { timeControlFitsCategory } from "@/lib/tournaments/format";
import { timeZoneForRegion } from "@/lib/tournaments/venues";

const FORMAT_TYPES = ["Rapid", "Blitz", "Classical"];
const SYSTEMS = [
  { value: "Swiss", label: "swiss" },
  { value: "Round Robin", label: "roundRobin" },
  { value: "Knockout", label: "knockout" },
] as const;

type ErrorKey = keyof (typeof messages)["Wizard"]["format"]["errors"];

type FieldErrors = Partial<
  Record<
    | "formatType"
    | "system"
    | "rounds"
    | "baseTime"
    | "startDate"
    | "endDate"
    | "registrationDeadline"
    | "maxParticipants",
    ErrorKey
  > & { restrictions: Record<string, ErrorKey> }
>;

const NO_ERRORS: FieldErrors = {};

function validate(
  data: FormatData,
  timeZone: string,
  {
    startDateLocked = false,
    capacityFloor = null,
    deadlineFloor = null,
  }: {
    startDateLocked?: boolean;
    capacityFloor?: number | null;
    deadlineFloor?: string | null;
  } = {},
): FieldErrors {
  const errors: FieldErrors = {};

  if (!data.formatType) errors.formatType = "formatTypeRequired";
  if (!data.system) errors.system = "systemRequired";

  if (data.rounds === "") {
    errors.rounds = "roundsRequired";
  } else if (Number(data.rounds) < 1 || Number(data.rounds) > 20) {
    errors.rounds = "roundsRange";
  }

  if (data.baseTime === "") {
    errors.baseTime = "baseTimeRequired";
  } else if (Number(data.baseTime) < 1) {
    errors.baseTime = "baseTimeMin";
  } else if (
    !timeControlFitsCategory(
      data.formatType.toLowerCase(),
      Number(data.baseTime),
      Number(data.increment || 0),
    )
  ) {
    errors.baseTime = "timeControlCategory";
  }

  // "Today" is today at the venue, not wherever the organizer's browser is: a
  // Bangkok tournament starting tomorrow is not in the past because the editor
  // is an hour ahead. Same zone the publish route and the edit freeze use.
  if (!data.startDate) {
    errors.startDate = "startDateRequired";
  } else if (
    // A start date the organizer can no longer move is not theirs to fix, and
    // once the tournament has started it is in the past by definition.
    !startDateLocked &&
    data.startDate <= getTodayInTimeZone(timeZone)
  ) {
    // Publish rejects a past start date anyway (422 from the publish route);
    // catching it here means the organizer finds out on the step that owns the
    // field instead of at the end of the wizard. It also matters more now that
    // edits freeze at tournament start — a draft saved with a past date would
    // be unpublishable and uneditable at the same time.
    errors.startDate = "startDateFuture";
  }
  if (!data.endDate) {
    errors.endDate = "endDateRequired";
  } else if (data.startDate && data.endDate < data.startDate) {
    errors.endDate = "endDateOrder";
  }

  if (!data.registrationDeadline) {
    errors.registrationDeadline = "deadlineRequired";
  } else if (
    (data.startDate &&
      data.registrationDeadline.slice(0, 10) > data.startDate) ||
    data.registrationDeadline >
      (latestDeadline(data.schedule) ?? data.registrationDeadline)
  ) {
    errors.registrationDeadline = "deadlineOrder";
  } else if (
    deadlineFloor !== null &&
    data.registrationDeadline < deadlineFloor
  ) {
    errors.registrationDeadline = "deadlineEarlier";
  }

  if (data.maxParticipants !== "") {
    if (Number(data.maxParticipants) < 2) {
      errors.maxParticipants = "maxMin";
    } else if (
      capacityFloor !== null &&
      Number(data.maxParticipants) < capacityFloor
    ) {
      errors.maxParticipants = "maxFloor";
    }
  }

  const restrictionErrors: Record<string, ErrorKey> = {};
  data.restrictions.forEach((r) => {
    if (!r.value.trim()) {
      restrictionErrors[r.id] = "valueRequired";
    }
  });
  if (Object.keys(restrictionErrors).length > 0) {
    errors.restrictions = restrictionErrors;
  }

  return errors;
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-cinzel text-gold-muted border-border mt-6 mb-3 border-t pt-5 text-xs font-bold tracking-widest uppercase">
      {children}
    </h3>
  );
}

export default function FormatStep() {
  const {
    basicInfoData,
    formatData,
    setFormatData,
    goNext,
    registerStepHandler,
    isLocked,
    capacityFloor,
    deadlineFloor,
  } = useTournamentWizard();

  // Memoized so it is a stable dependency of attemptNext below.
  const timeZone = useMemo(
    () =>
      timeZoneForRegion(basicInfoData.venueCountry, basicInfoData.venueState),
    [basicInfoData.venueCountry, basicInfoData.venueState],
  );

  // WizardShell only mounts steps after the context has hydrated, so the
  // context value is already the restored one here.
  const [form, setForm] = useState<FormatData>(formatData);
  const [showErrors, setShowErrors] = useState(false);
  const uid = useId();
  const t = useTranslations("Wizard.format");
  const tWizard = useTranslations("Wizard");
  const tChess = useTranslations("Chess");
  const formatLabel = useFormatLabel();
  const startDateLocked = useMemo(() => isLocked("start_date"), [isLocked]);

  // Errors are derived from the form — no need to mirror them into state.
  const errors = showErrors
    ? validate(form, timeZone, {
        startDateLocked,
        capacityFloor,
        deadlineFloor,
      })
    : NO_ERRORS;
  const errorText = (key: ErrorKey | undefined) =>
    key ? t(`errors.${key}`, { floor: capacityFloor ?? 0 }) : null;

  const field = <K extends keyof FormatData>(key: K, value: FormatData[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  const addRestriction = () => {
    const newRow: Restriction = {
      id: newRowId(),
      kind: "max_rating",
      value: "",
    };
    setForm((f) => ({ ...f, restrictions: [...f.restrictions, newRow] }));
  };

  const removeRestriction = (id: string) => {
    setForm((f) => ({
      ...f,
      restrictions: f.restrictions.filter((r) => r.id !== id),
    }));
  };

  const updateRestrictionValue = (id: string, value: string) => {
    setForm((f) => ({
      ...f,
      restrictions: f.restrictions.map((r) =>
        r.id === id ? { ...r, value } : r,
      ),
    }));
  };

  // Changing the kind clears the value — a value entered for one kind (e.g. a
  // rating number) is meaningless for another (e.g. a country), and the
  // Nationality dropdown needs a clean slate rather than stale free text.
  const changeRestrictionKind = (id: string, kind: RestrictionKind) => {
    setForm((f) => ({
      ...f,
      restrictions: f.restrictions.map((r) =>
        r.id === id ? { ...r, kind, value: "" } : r,
      ),
    }));
  };

  const scheduleLocked = isLocked("schedule");

  const attemptNext = useCallback(async () => {
    setShowErrors(true);
    const fieldErrors = validate(form, timeZone, {
      startDateLocked,
      capacityFloor,
      deadlineFloor,
    });
    const hasErrors =
      Object.keys(fieldErrors).filter((k) => k !== "restrictions").length > 0 ||
      Object.keys(fieldErrors.restrictions ?? {}).length > 0 ||
      (!scheduleLocked && form.schedule.length === 0) ||
      Object.keys(
        scheduleRowErrors(form.schedule, form.startDate, form.endDate),
      ).length > 0;
    if (hasErrors) return;
    setFormatData(form);
    goNext();
  }, [
    form,
    timeZone,
    startDateLocked,
    capacityFloor,
    deadlineFloor,
    scheduleLocked,
    setFormatData,
    goNext,
  ]);

  useEffect(() => {
    registerStepHandler(1, attemptNext);
  }, [registerStepHandler, attemptNext]);

  const locale = useLocale();
  const maxAge = Number(
    form.restrictions.find((r) => r.kind === "max_age")?.value,
  );
  const exampleAge = Number.isInteger(maxAge) && maxAge > 0 ? maxAge : 12;

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">{t("intro")}</p>

      <LockedFieldset locked={isLocked("format")}>
        {/* Format Type + System */}
        <div className="input-row">
          <div className="form-group">
            <div className="label-row">
              <label htmlFor={`${uid}-format-type`} className="input-label">
                {t("formatType")}
              </label>
              <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
                *
              </span>
            </div>
            <select
              id={`${uid}-format-type`}
              className={`input ${showErrors && errors.formatType ? "input-error" : ""}`}
              {...errorAttributes(
                `${uid}-format-type-error`,
                errors.formatType,
              )}
              value={form.formatType}
              onChange={(e) => field("formatType", e.target.value)}
            >
              <option value="">{t("selectFormat")}</option>
              {FORMAT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {formatLabel(type)}
                </option>
              ))}
            </select>
            {showErrors && errors.formatType && (
              <p id={`${uid}-format-type-error`} className="input-hint error">
                {errorText(errors.formatType)}
              </p>
            )}
          </div>

          <div className="form-group">
            <div className="label-row">
              <label htmlFor={`${uid}-system`} className="input-label">
                {t("system")}
              </label>
              <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
                *
              </span>
            </div>
            <select
              id={`${uid}-system`}
              className={`input ${showErrors && errors.system ? "input-error" : ""}`}
              {...errorAttributes(`${uid}-system-error`, errors.system)}
              value={form.system}
              onChange={(e) => field("system", e.target.value)}
            >
              <option value="">{t("selectSystem")}</option>
              {SYSTEMS.map((s) => (
                <option key={s.value} value={s.value}>
                  {tChess(`systems.${s.label}`)}
                </option>
              ))}
            </select>
            {showErrors && errors.system && (
              <p id={`${uid}-system-error`} className="input-hint error">
                {errorText(errors.system)}
              </p>
            )}
          </div>
        </div>
      </LockedFieldset>

      {/* Number of Rounds */}
      <div className="form-group">
        <div className="label-row">
          <label htmlFor={`${uid}-rounds`} className="input-label">
            {t("rounds")}
          </label>
          <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
            *
          </span>
        </div>
        <input
          id={`${uid}-rounds`}
          type="number"
          disabled={isLocked("rounds")}
          className={`input w-32 ${showErrors && errors.rounds ? "input-error" : ""}`}
          {...errorAttributes(`${uid}-rounds-error`, errors.rounds)}
          value={form.rounds === "" ? "" : String(form.rounds)}
          min={1}
          max={20}
          onChange={(e) => {
            const raw = e.target.value;
            field("rounds", raw === "" ? "" : Number(raw));
          }}
        />
        {showErrors && errors.rounds && (
          <p id={`${uid}-rounds-error`} className="input-hint error">
            {errorText(errors.rounds)}
          </p>
        )}
      </div>

      <SectionHeader>{t("timeControl")}</SectionHeader>

      <LockedFieldset locked={isLocked("time_control")}>
        <div className="input-row">
          <div className="form-group">
            <div className="label-row">
              <label htmlFor={`${uid}-base-time`} className="input-label">
                {t("baseTime")}
              </label>
              <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
                *
              </span>
            </div>
            <input
              id={`${uid}-base-time`}
              type="number"
              className={`input w-32 ${showErrors && errors.baseTime ? "input-error" : ""}`}
              {...errorAttributes(`${uid}-base-time-error`, errors.baseTime)}
              value={form.baseTime === "" ? "" : String(form.baseTime)}
              min={1}
              onChange={(e) => {
                const raw = e.target.value;
                field("baseTime", raw === "" ? "" : Number(raw));
              }}
            />
            {showErrors && errors.baseTime && (
              <p id={`${uid}-base-time-error`} className="input-hint error">
                {errorText(errors.baseTime)}
              </p>
            )}
          </div>

          <div className="form-group">
            <div className="label-row">
              <label htmlFor={`${uid}-increment`} className="input-label">
                {t("increment")}
              </label>
              <span className="label-optional">{tWizard("optional")}</span>
            </div>
            <input
              id={`${uid}-increment`}
              type="number"
              className="input w-32"
              value={form.increment === "" ? "" : String(form.increment)}
              min={0}
              onChange={(e) => {
                const raw = e.target.value;
                field("increment", raw === "" ? "" : Number(raw));
              }}
            />
          </div>
        </div>

        <div className="form-group">
          <div className="label-row">
            <label htmlFor={`${uid}-delay`} className="input-label">
              {t("delay")}
            </label>
            <span className="label-optional">{tWizard("optional")}</span>
          </div>
          <input
            id={`${uid}-delay`}
            type="number"
            className="input w-32"
            value={form.delay === "" ? "" : String(form.delay)}
            min={0}
            onChange={(e) => {
              const raw = e.target.value;
              field("delay", raw === "" ? "" : Number(raw));
            }}
          />
          <p className="input-hint">{t("delayHint")}</p>
        </div>
      </LockedFieldset>

      <SectionHeader>{t("scheduleCapacity")}</SectionHeader>

      <div className="input-row">
        <div className="form-group">
          <div className="label-row">
            <label htmlFor={`${uid}-start-date`} className="input-label">
              {t("startDate")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <input
            id={`${uid}-start-date`}
            type="date"
            className={`input ${showErrors && errors.startDate ? "input-error" : ""}`}
            {...errorAttributes(`${uid}-start-date-error`, errors.startDate)}
            value={form.startDate}
            onChange={(e) => field("startDate", e.target.value)}
            disabled={startDateLocked}
          />
          {showErrors && errors.startDate && (
            <p id={`${uid}-start-date-error`} className="input-hint error">
              {errorText(errors.startDate)}
            </p>
          )}
        </div>

        <div className="form-group">
          <div className="label-row">
            <label htmlFor={`${uid}-end-date`} className="input-label">
              {t("endDate")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <input
            id={`${uid}-end-date`}
            type="date"
            className={`input ${showErrors && errors.endDate ? "input-error" : ""}`}
            {...errorAttributes(`${uid}-end-date-error`, errors.endDate)}
            value={form.endDate}
            onChange={(e) => field("endDate", e.target.value)}
            disabled={isLocked("end_date")}
          />
          {showErrors && errors.endDate && (
            <p id={`${uid}-end-date-error`} className="input-hint error">
              {errorText(errors.endDate)}
            </p>
          )}
        </div>
      </div>

      <div className="input-row">
        <div className="form-group">
          <div className="label-row">
            <label htmlFor={`${uid}-reg-deadline`} className="input-label">
              {t("registrationDeadline")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <input
            id={`${uid}-reg-deadline`}
            type="datetime-local"
            className={`input ${showErrors && errors.registrationDeadline ? "input-error" : ""}`}
            {...errorAttributes(
              `${uid}-reg-deadline-error`,
              errors.registrationDeadline,
            )}
            value={form.registrationDeadline}
            min={deadlineFloor ?? undefined}
            onChange={(e) => field("registrationDeadline", e.target.value)}
            disabled={isLocked("registration_deadline")}
          />
          {showErrors && errors.registrationDeadline ? (
            <p id={`${uid}-reg-deadline-error`} className="input-hint error">
              {errorText(errors.registrationDeadline)}
            </p>
          ) : (
            <p className="input-hint">
              {t(deadlineFloor ? "deadlineHintPublished" : "deadlineHint")}
            </p>
          )}
        </div>

        <div className="form-group">
          <div className="label-row">
            <label htmlFor={`${uid}-max-participants`} className="input-label">
              {t("maxParticipants")}
            </label>
          </div>
          <input
            id={`${uid}-max-participants`}
            type="number"
            aria-invalid={Boolean(errors.maxParticipants)}
            aria-describedby={`${uid}-max-participants-hint`}
            className={`input w-32 ${showErrors && errors.maxParticipants ? "input-error" : ""}`}
            value={
              form.maxParticipants === "" ? "" : String(form.maxParticipants)
            }
            min={capacityFloor ?? 2}
            onChange={(e) => {
              const raw = e.target.value;
              field("maxParticipants", raw === "" ? "" : Number(raw));
            }}
            disabled={isLocked("max_participants")}
          />
          <p
            id={`${uid}-max-participants-hint`}
            className={`input-hint ${showErrors && errors.maxParticipants ? "error" : ""}`}
          >
            {showErrors && errors.maxParticipants
              ? errorText(errors.maxParticipants)
              : capacityFloor !== null
                ? t("capacityFloor", { floor: capacityFloor })
                : t("maxParticipantsHint")}
          </p>
        </div>
      </div>

      <SectionHeader>{t("rating")}</SectionHeader>

      <div className="mb-2 flex gap-6">
        <label className="font-lato text-text-body flex cursor-pointer items-center gap-2 text-sm select-none">
          <input
            type="checkbox"
            className="accent-gold-bright h-4 w-4 cursor-pointer"
            checked={form.fideRated}
            onChange={(e) => field("fideRated", e.target.checked)}
            disabled={isLocked("is_fide_rated")}
          />
          {tChess("fideRated")}
        </label>
        <label className="font-lato text-text-body flex cursor-pointer items-center gap-2 text-sm select-none">
          <input
            type="checkbox"
            className="accent-gold-bright h-4 w-4 cursor-pointer"
            checked={form.mcfRated}
            onChange={(e) => field("mcfRated", e.target.checked)}
            disabled={isLocked("is_national_rated")}
          />
          {tChess("mcfRated")}
        </label>
      </div>

      <SectionHeader>{t("restrictions")}</SectionHeader>

      <LockedFieldset locked={isLocked("restrictions")}>
        <p className="font-lato text-text-muted -mt-1 mb-3 text-xs">
          {t("restrictionsHint")}
        </p>

        {form.restrictions.length > 0 && (
          <div className="mb-3 flex flex-col gap-2">
            {form.restrictions.map((r) => (
              <div key={r.id} className="flex items-start gap-2">
                <select
                  className="input"
                  style={{ width: "175px", flexShrink: 0 }}
                  value={r.kind}
                  onChange={(e) =>
                    changeRestrictionKind(
                      r.id,
                      e.target.value as RestrictionKind,
                    )
                  }
                  aria-label={t("restrictionType")}
                >
                  {RESTRICTION_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {tWizard(`restrictionKinds.${k}`)}
                    </option>
                  ))}
                </select>
                <div className="min-w-0 flex-1">
                  {r.kind === "nationality" ? (
                    <CountryDropdown
                      placeholder={t("selectCountry")}
                      defaultValue={r.value || undefined}
                      onChange={(c) => updateRestrictionValue(r.id, c.alpha2)}
                      {...errorAttributes(
                        `${r.id}-error`,
                        errors.restrictions?.[r.id],
                      )}
                    />
                  ) : r.kind === "gender" ? (
                    <select
                      className={`input ${
                        showErrors && errors.restrictions?.[r.id]
                          ? "input-error"
                          : ""
                      }`}
                      value={r.value}
                      aria-label={t("restrictionValue")}
                      {...errorAttributes(
                        `${r.id}-error`,
                        errors.restrictions?.[r.id],
                      )}
                      onChange={(e) =>
                        updateRestrictionValue(r.id, e.target.value)
                      }
                    >
                      <option value="">{t("select")}</option>
                      <option value="male">{tChess("gender.male")}</option>
                      <option value="female">{tChess("gender.female")}</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      className={`input ${
                        showErrors && errors.restrictions?.[r.id]
                          ? "input-error"
                          : ""
                      }`}
                      placeholder={t("value")}
                      value={r.value}
                      aria-label={t("restrictionValue")}
                      {...errorAttributes(
                        `${r.id}-error`,
                        errors.restrictions?.[r.id],
                      )}
                      onChange={(e) =>
                        updateRestrictionValue(r.id, e.target.value)
                      }
                    />
                  )}
                  {showErrors && errors.restrictions?.[r.id] && (
                    <p id={`${r.id}-error`} className="input-hint error">
                      {errorText(errors.restrictions[r.id])}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={t("removeRestriction")}
                  className="font-lato border-border text-text-muted hover:text-danger hover:border-danger-border flex cursor-pointer items-center justify-center rounded-md border bg-transparent transition duration-200"
                  style={{ width: "36px", height: "38px", flexShrink: 0 }}
                  onClick={() => removeRestriction(r.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <button
          type="button"
          className="font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200"
          onClick={addRestriction}
        >
          {t("addRestriction")}
        </button>

        <fieldset className="mt-5">
          <legend className="font-lato text-text-secondary text-sm font-medium">
            {t("ageCutoff.label")}
          </legend>
          <p className="font-lato text-text-muted mt-1 mb-3 text-xs">
            {t("ageCutoff.hint")}
          </p>
          <div className="flex flex-col gap-3">
            {AGE_CUTOFFS.map((cutoff) => (
              <label
                key={cutoff}
                className="font-lato text-text-body flex cursor-pointer items-start gap-2 text-sm"
              >
                <input
                  type="radio"
                  name="age-cutoff"
                  className="accent-gold-bright mt-0.5 h-4 w-4 cursor-pointer"
                  checked={form.ageCutoff === cutoff}
                  onChange={() => setForm((f) => ({ ...f, ageCutoff: cutoff }))}
                />
                <span>
                  {t(`ageCutoff.${cutoff}.label`)}
                  <span className="text-text-muted block text-xs">
                    {t(`ageCutoff.${cutoff}.hint`, { age: exampleAge })}
                    {form.startDate && (
                      <>
                        {" "}
                        {t("ageCutoff.example", {
                          age: exampleAge,
                          date: formatCalendarDate(
                            earliestBirthDate(
                              exampleAge,
                              ageCountingOf({
                                age_cutoff: cutoff,
                                start_date: form.startDate,
                              }),
                            ),
                            undefined,
                            locale,
                          ),
                        })}
                      </>
                    )}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </LockedFieldset>

      <SectionHeader>{t("scheduleTitle")}</SectionHeader>

      <ScheduleEditor
        rows={form.schedule}
        onChange={(rows) => field("schedule", rows)}
        startDate={form.startDate}
        endDate={form.endDate}
        timeZone={timeZone}
        locked={scheduleLocked}
        showErrors={showErrors}
      />
    </div>
  );
}
