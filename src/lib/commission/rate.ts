import {
  DEFAULT_TIME_ZONE,
  addCalendarDays,
  getTodayInTimeZone,
  toInstantInTimeZone,
} from "@/lib/tournaments/datetime";

const INCREASE_NOTICE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const RATE_RE = /^\d{1,3}(\.\d{1,2})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function formatRate(rate: number | string): string {
  return `${Number(rate)}%`;
}

const RINGGIT_RE = /^\d{1,6}(\.\d{1,2})?$/;

export function parseRinggitToCents(value: unknown): number | null {
  const text =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : "";
  if (!RINGGIT_RE.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export function parseRate(value: unknown): number | null {
  const text =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : "";
  if (!RATE_RE.test(text)) return null;
  const rate = Number(text);
  return rate >= 0 && rate < 100 ? rate : null;
}

export function isCalendarDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DATE_RE.test(value) &&
    addCalendarDays(value, 0) === value &&
    !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())
  );
}

export function effectiveInstant(date: string): string {
  return toInstantInTimeZone(`${date}T00:00`, DEFAULT_TIME_ZONE);
}

export function todayInMalaysia(now: Date = new Date()): string {
  return getTodayInTimeZone(DEFAULT_TIME_ZONE, now);
}

export function earliestIncreaseDate(now: Date = new Date()): string {
  const notBefore = now.getTime() + INCREASE_NOTICE_DAYS * DAY_MS;
  let date = addCalendarDays(todayInMalaysia(now), INCREASE_NOTICE_DAYS);
  while (new Date(effectiveInstant(date)).getTime() < notBefore) {
    date = addCalendarDays(date, 1);
  }
  return date;
}
