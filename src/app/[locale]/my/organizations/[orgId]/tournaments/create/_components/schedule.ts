import type messages from "@/i18n/messages/en.json";
import {
  addCalendarDays,
  toInstantInTimeZone,
  toLocalDateTimeInput,
} from "@/lib/tournaments/datetime";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import type { ScheduleRow } from "../types";

type ScheduleErrorKey = Extract<
  keyof (typeof messages)["Wizard"]["format"]["errors"],
  `schedule${string}`
>;

const MAX_DAYS = 31;

export function tournamentDays(startDate: string, endDate: string): string[] {
  if (!startDate || !endDate || endDate < startDate) return [];
  const days: string[] = [];
  for (
    let day = startDate;
    day <= endDate && days.length < MAX_DAYS;
    day = addCalendarDays(day, 1)
  ) {
    days.push(day);
  }
  return days;
}

export function toScheduleRows(
  items: ScheduleItem[],
  timeZone: string,
): ScheduleRow[] {
  return items.map((item, index) => {
    const start = toLocalDateTimeInput(item.starts_at, timeZone);
    const end = toLocalDateTimeInput(item.ends_at, timeZone);
    return {
      id: `schedule-${index}`,
      title: item.title,
      date: start.slice(0, 10),
      startTime: start.slice(11, 16),
      endTime:
        end.slice(0, 10) > start.slice(0, 10) ? "23:59" : end.slice(11, 16),
    };
  });
}

export function toScheduleItems(
  rows: ScheduleRow[],
  timeZone: string,
): ScheduleItem[] {
  return rows.map((row) => ({
    title: row.title.trim(),
    starts_at: toInstantInTimeZone(`${row.date}T${row.startTime}`, timeZone),
    ends_at: toInstantInTimeZone(`${row.date}T${row.endTime}`, timeZone),
  }));
}

export function scheduleRowErrors(
  rows: ScheduleRow[],
  startDate: string,
  endDate: string,
): Record<string, ScheduleErrorKey> {
  const errors: Record<string, ScheduleErrorKey> = {};
  for (const row of rows) {
    if (!row.title.trim()) errors[row.id] = "scheduleTitleRequired";
    else if (!row.date || row.date < startDate || row.date > endDate) {
      errors[row.id] = "scheduleDayRequired";
    } else if (!row.startTime || !row.endTime)
      errors[row.id] = "scheduleTimeRequired";
    else if (row.endTime < row.startTime)
      errors[row.id] = "scheduleEndBeforeStart";
  }
  return errors;
}
