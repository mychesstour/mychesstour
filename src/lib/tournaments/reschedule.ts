const RESCHEDULE_MAX_MONTHS = 6;

export type RescheduleChoice = "keep" | "refund";

export function isRescheduleChoice(value: unknown): value is RescheduleChoice {
  return value === "keep" || value === "refund";
}

export type RescheduleDateProblem =
  | "invalid"
  | "end_before_start"
  | "unchanged"
  | "not_future"
  | "too_late";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
}

export function addCalendarMonths(date: string, months: number): string {
  const match = DATE_RE.exec(date);
  if (!match) return date;
  const [, y, m, d] = match.map(Number);
  const firstOfTarget = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(
      firstOfTarget.getUTCFullYear(),
      firstOfTarget.getUTCMonth() + 1,
      0,
    ),
  ).getUTCDate();
  firstOfTarget.setUTCDate(Math.min(d, lastDay));
  return firstOfTarget.toISOString().slice(0, 10);
}

export function latestRescheduleStart(originalStart: string): string {
  return addCalendarMonths(originalStart, RESCHEDULE_MAX_MONTHS);
}

export interface RescheduleDates {
  oldStart: string;
  oldEnd: string;
  newStart: unknown;
  newEnd: unknown;
  today: string;
}

export function rescheduleDateProblem({
  oldStart,
  oldEnd,
  newStart,
  newEnd,
  today,
}: RescheduleDates): RescheduleDateProblem | null {
  if (!isCalendarDate(newStart) || !isCalendarDate(newEnd)) return "invalid";
  if (newEnd < newStart) return "end_before_start";
  if (newStart === oldStart && newEnd === oldEnd) return "unchanged";
  if (newStart <= today) return "not_future";
  if (newStart > latestRescheduleStart(oldStart)) return "too_late";
  return null;
}
