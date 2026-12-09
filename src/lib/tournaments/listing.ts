import { addCalendarDays } from "./datetime";

export const PAST_WINDOW_DAYS = 30;

export function isPubliclyListed(endDate: string, today: string): boolean {
  return endDate >= addCalendarDays(today, -PAST_WINDOW_DAYS);
}
