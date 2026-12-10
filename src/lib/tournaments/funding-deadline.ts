import {
  addCalendarDays,
  getTodayInTimeZone,
  resolveTimeZone,
  toCalendarDateInTimeZone,
} from "./datetime";

const FUNDING_REMINDER_DAYS = 7;

export type FundingDeadlineStage =
  | "collecting"
  | "deadline_near"
  | "deadline_passed"
  | "start_reached";

export function fundingDeadlineStage(
  tournament: {
    registrationDeadline: string;
    startDate: string;
    timeZone: string | null | undefined;
  },
  now: Date = new Date(),
): FundingDeadlineStage {
  const timeZone = resolveTimeZone(tournament.timeZone);
  const today = getTodayInTimeZone(timeZone, now);
  if (today >= tournament.startDate) return "start_reached";
  if (now.getTime() >= new Date(tournament.registrationDeadline).getTime()) {
    return "deadline_passed";
  }
  const deadlineDate = toCalendarDateInTimeZone(
    tournament.registrationDeadline,
    timeZone,
  );
  if (
    deadlineDate &&
    today >= addCalendarDays(deadlineDate, -FUNDING_REMINDER_DAYS)
  ) {
    return "deadline_near";
  }
  return "collecting";
}
