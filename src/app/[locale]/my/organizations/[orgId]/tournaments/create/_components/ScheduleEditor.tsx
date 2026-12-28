"use client";

import { useId } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Locale } from "@/i18n/locales";
import {
  formatCalendarDate,
  timeZoneAbbreviation,
} from "@/lib/tournaments/datetime";
import { MAX_SCHEDULE_ITEMS } from "@/lib/tournaments/schedule";
import type { ScheduleRow } from "../types";
import { errorAttributes, FORM_ERROR } from "@/lib/forms/first-error";
import LockedFieldset from "./LockedFieldset";
import { newRowId } from "./rowId";
import { scheduleRowErrors, tournamentDays } from "./schedule";

interface Props {
  rows: ScheduleRow[];
  onChange: (rows: ScheduleRow[]) => void;
  startDate: string;
  endDate: string;
  timeZone: string;
  locked: boolean;
  showErrors: boolean;
}

const DAY_LABEL: Intl.DateTimeFormatOptions = {
  weekday: "short",
  day: "numeric",
  month: "short",
};

export default function ScheduleEditor({
  rows,
  onChange,
  startDate,
  endDate,
  timeZone,
  locked,
  showErrors,
}: Props) {
  const t = useTranslations("Wizard.format");
  const locale = useLocale() as Locale;
  const uid = useId();
  const days = tournamentDays(startDate, endDate);
  const errors = showErrors ? scheduleRowErrors(rows, startDate, endDate) : {};

  const update = (id: string, patch: Partial<ScheduleRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const add = () => {
    const last = rows.at(-1);
    onChange([
      ...rows,
      {
        id: newRowId(),
        title: "",
        date: last?.date ?? days[0] ?? "",
        startTime: "",
        endTime: "",
      },
    ]);
  };

  return (
    <LockedFieldset locked={locked}>
      <p className="font-lato text-text-muted -mt-1 mb-3 text-xs">
        {t("scheduleIntro", { zone: timeZoneAbbreviation(timeZone) })}
      </p>

      {days.length === 0 ? (
        <p className="font-lato text-text-muted text-xs">
          {t("scheduleNeedsDates")}
        </p>
      ) : (
        <>
          {rows.length > 0 && (
            <div className="mb-3 flex flex-col gap-3">
              {rows.map((row, index) => {
                const error = errors[row.id];
                const prefix = `${uid}-${index}`;
                const titleError = error === "scheduleTitleRequired";
                const dayError = error === "scheduleDayRequired";
                const timeError = error === "scheduleTimeRequired";
                const startError =
                  (timeError && !row.startTime) || error === "scheduleOverlap";
                const endError =
                  (timeError && !row.endTime) ||
                  error === "scheduleEndBeforeStart";
                return (
                  <div key={row.id}>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="font-lato text-text-muted min-w-40 flex-1 text-xs">
                        {t("scheduleItem")}
                        <input
                          id={`${prefix}-title`}
                          className={`input mt-1 ${titleError ? "input-error" : ""}`}
                          {...errorAttributes(`${prefix}-error`, titleError)}
                          value={row.title}
                          maxLength={120}
                          placeholder={t("scheduleItemPlaceholder")}
                          onChange={(e) =>
                            update(row.id, { title: e.target.value })
                          }
                        />
                      </label>
                      <label className="font-lato text-text-muted text-xs">
                        {t("scheduleDay")}
                        <select
                          className={`input mt-1 ${dayError ? "input-error" : ""}`}
                          {...errorAttributes(`${prefix}-error`, dayError)}
                          value={days.includes(row.date) ? row.date : ""}
                          onChange={(e) =>
                            update(row.id, { date: e.target.value })
                          }
                        >
                          <option value="">—</option>
                          {days.map((day) => (
                            <option key={day} value={day}>
                              {formatCalendarDate(day, DAY_LABEL, locale)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="font-lato text-text-muted text-xs">
                        {t("scheduleStart")}
                        <input
                          type="time"
                          className={`input mt-1 ${startError ? "input-error" : ""}`}
                          {...errorAttributes(`${prefix}-error`, startError)}
                          value={row.startTime}
                          onChange={(e) =>
                            update(row.id, { startTime: e.target.value })
                          }
                        />
                      </label>
                      <label className="font-lato text-text-muted text-xs">
                        {t("scheduleEnd")}
                        <input
                          type="time"
                          className={`input mt-1 ${endError ? "input-error" : ""}`}
                          {...errorAttributes(`${prefix}-error`, endError)}
                          value={row.endTime}
                          onChange={(e) =>
                            update(row.id, { endTime: e.target.value })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        aria-label={t("scheduleRemove")}
                        className="font-lato border-border text-text-muted hover:text-danger hover:border-danger-border flex cursor-pointer items-center justify-center rounded-md border bg-transparent transition duration-200"
                        style={{ width: "36px", height: "38px", flexShrink: 0 }}
                        onClick={() =>
                          onChange(rows.filter((r) => r.id !== row.id))
                        }
                      >
                        ×
                      </button>
                    </div>
                    {error && (
                      <p id={`${prefix}-error`} className="input-hint error">
                        {t(`errors.${error}`)}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showErrors && !locked && rows.length === 0 && (
            <p {...FORM_ERROR} className="input-hint error mb-2">
              {t("errors.scheduleRequired")}
            </p>
          )}

          {rows.length < MAX_SCHEDULE_ITEMS ? (
            <button
              type="button"
              className="font-cinzel border-border text-text-secondary hover:border-gold-muted hover:text-text-primary cursor-pointer rounded-md border bg-transparent px-4 py-2 text-xs font-bold tracking-widest uppercase transition duration-200"
              onClick={add}
            >
              {t("scheduleAdd")}
            </button>
          ) : (
            <p className="font-lato text-text-muted text-xs">
              {t("scheduleMax", { max: MAX_SCHEDULE_ITEMS })}
            </p>
          )}
        </>
      )}
    </LockedFieldset>
  );
}
