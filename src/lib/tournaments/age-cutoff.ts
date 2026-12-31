import { addCalendarDays } from "@/lib/tournaments/datetime";

export const AGE_CUTOFFS = ["january_1", "birthday", "december_31"] as const;

export type AgeCutoff = (typeof AGE_CUTOFFS)[number];

export const DEFAULT_AGE_CUTOFF: AgeCutoff = "january_1";

export interface AgeCounting {
  date: string;
  maxAgeDate: string;
}

export function isAgeCutoff(value: unknown): value is AgeCutoff {
  return AGE_CUTOFFS.some((cutoff) => cutoff === value);
}

export function ageCountingOf(tournament: {
  age_cutoff: AgeCutoff | null;
  start_date: string;
}): AgeCounting {
  const { age_cutoff, start_date } = tournament;
  const year = start_date.slice(0, 4);
  switch (age_cutoff) {
    case "january_1": {
      const date = `${year}-01-01`;
      return { date, maxAgeDate: addCalendarDays(date, -1) };
    }
    case "december_31":
      return { date: `${year}-12-31`, maxAgeDate: `${year}-12-31` };
    default:
      return { date: start_date, maxAgeDate: start_date };
  }
}

export function latestBirthDate(minAge: number, { date }: AgeCounting): string {
  const [year, month, day] = date.split("-").map(Number);
  const birthday = new Date(Date.UTC(year - minAge, month - 1, day));
  const noSuchDay = birthday.getUTCMonth() !== month - 1;
  const iso = birthday.toISOString().slice(0, 10);
  return noSuchDay ? addCalendarDays(iso, -1) : iso;
}

export function earliestBirthDate(
  maxAge: number,
  { maxAgeDate }: AgeCounting,
): string {
  const [year, month, day] = addCalendarDays(maxAgeDate, 1)
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year - maxAge, month - 1, day))
    .toISOString()
    .slice(0, 10);
}
