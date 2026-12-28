import type messages from "@/i18n/messages/en.json";
import { addCalendarDays } from "@/lib/tournaments/datetime";
import {
  scheduleOverlaps,
  wallClock,
  type ScheduleItem,
} from "@/lib/tournaments/schedule";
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

const HOUR_MS = 3_600_000;

function firstStart(rows: ScheduleRow[]): string | null {
  const starts = rows
    .filter((row) => row.date && row.startTime)
    .map((row) => `${row.date}T${row.startTime}`)
    .sort();
  return starts[0] ?? null;
}

export function latestDeadline(rows: ScheduleRow[]): string | null {
  const first = firstStart(rows);
  if (!first) return null;
  return new Date(Date.parse(`${first}:00Z`) - HOUR_MS)
    .toISOString()
    .slice(0, 16);
}

export function toScheduleRows(items: ScheduleItem[]): ScheduleRow[] {
  return items.map((item, index) => {
    const start = wallClock(item.starts_at) ?? "";
    const end = wallClock(item.ends_at) ?? "";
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

export function toScheduleItems(rows: ScheduleRow[]): ScheduleItem[] {
  return rows.map((row) => ({
    title: row.title.trim(),
    starts_at: `${row.date}T${row.startTime}:00`,
    ends_at: `${row.date}T${row.endTime}:00`,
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
  const timed = rows
    .filter((row) => row.date && row.startTime && row.endTime)
    .filter((row) => row.endTime >= row.startTime)
    .map((row) => ({ id: row.id, ...toScheduleItems([row])[0] }));
  for (const { item } of scheduleOverlaps(timed)) {
    errors[item.id] ??= "scheduleOverlap";
  }
  return errors;
}
