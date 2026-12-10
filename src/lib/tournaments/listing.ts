import {
  addCalendarDays,
  getTodayInTimeZone,
  resolveTimeZone,
} from "./datetime";

export const PAST_WINDOW_DAYS = 30;

export function isPubliclyListed(endDate: string, today: string): boolean {
  return endDate >= addCalendarDays(today, -PAST_WINDOW_DAYS);
}

export function isArchived(
  tournament: { end_date: string; timezone?: string | null },
  now: Date = new Date(),
): boolean {
  const today = getTodayInTimeZone(resolveTimeZone(tournament.timezone), now);
  return !isPubliclyListed(tournament.end_date, today);
}

export function listedEndDateFloor(now: Date = new Date()): string {
  return addCalendarDays(
    now.toISOString().slice(0, 10),
    -(PAST_WINDOW_DAYS + 1),
  );
}
