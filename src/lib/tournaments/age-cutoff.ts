import { addCalendarDays } from "@/lib/tournaments/datetime";

export const AGE_CUTOFFS = ["january_1", "start_date", "december_31"] as const;

export type AgeCutoff = (typeof AGE_CUTOFFS)[number];

export const DEFAULT_AGE_CUTOFF: AgeCutoff = "january_1";

export function isAgeCutoff(value: unknown): value is AgeCutoff {
  return AGE_CUTOFFS.some((cutoff) => cutoff === value);
}

export function ageCutoffDate(
  startDate: string | null,
  cutoff: AgeCutoff = DEFAULT_AGE_CUTOFF,
  now: Date = new Date(),
): string {
  if (!startDate) return `${now.getUTCFullYear()}-01-01`;
  if (cutoff === "start_date") return startDate;
  const year = startDate.slice(0, 4);
  return cutoff === "december_31" ? `${year}-12-31` : `${year}-01-01`;
}

export function ageCutoffOf(
  cutoffDate: string | null,
  startDate: string | null,
): AgeCutoff | null {
  if (!cutoffDate || !startDate) return null;
  return (
    AGE_CUTOFFS.find(
      (cutoff) => ageCutoffDate(startDate, cutoff) === cutoffDate,
    ) ?? null
  );
}

function isNewYearsDay(date: string): boolean {
  return date.slice(5, 10) === "01-01";
}

export function maxAgeJudgedOn(cutoffDate: string): string {
  return isNewYearsDay(cutoffDate)
    ? addCalendarDays(cutoffDate, -1)
    : cutoffDate;
}

export function earliestBirthDate(maxAge: number, cutoffDate: string): string {
  const [year, month, day] = addCalendarDays(maxAgeJudgedOn(cutoffDate), 1)
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year - maxAge, month - 1, day))
    .toISOString()
    .slice(0, 10);
}
