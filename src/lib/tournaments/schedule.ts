import {
  addCalendarDays,
  toInstantInTimeZone,
  toLocalDateTimeInput,
} from "@/lib/tournaments/datetime";

export const MAX_SCHEDULE_ITEMS = 50;
const SCHEDULE_TITLE_MAX = 120;

export type ScheduleItem = {
  title: string;
  starts_at: string;
  ends_at: string;
};

export type ScheduleItemProblem = "title" | "times" | "order" | "outside_dates";

interface TournamentDates {
  startDate: string;
  endDate: string;
  timeZone: string;
}

function instant(value: string): number {
  return new Date(value).getTime();
}

function dateWindow({ startDate, endDate, timeZone }: TournamentDates) {
  return {
    first: instant(toInstantInTimeZone(`${startDate}T00:00`, timeZone)),
    last: instant(
      toInstantInTimeZone(`${addCalendarDays(endDate, 1)}T00:00`, timeZone),
    ),
  };
}

export function scheduleItemProblem(
  item: ScheduleItem,
  dates: TournamentDates,
): ScheduleItemProblem | null {
  const title = item.title.trim();
  if (!title || title.length > SCHEDULE_TITLE_MAX) return "title";
  const starts = instant(item.starts_at);
  const ends = instant(item.ends_at);
  if (Number.isNaN(starts) || Number.isNaN(ends)) return "times";
  if (ends < starts) return "order";
  const { first, last } = dateWindow(dates);
  if (starts < first || ends > last) return "outside_dates";
  return null;
}

export function parseScheduleItems(
  raw: unknown,
): ScheduleItem[] | "invalid" | "too_many" {
  if (!Array.isArray(raw)) return "invalid";
  if (raw.length > MAX_SCHEDULE_ITEMS) return "too_many";
  const items: ScheduleItem[] = [];
  for (const entry of raw) {
    const { title, starts_at, ends_at } = (entry ?? {}) as Record<
      string,
      unknown
    >;
    if (
      typeof title !== "string" ||
      typeof starts_at !== "string" ||
      typeof ends_at !== "string"
    ) {
      return "invalid";
    }
    items.push({ title: title.trim(), starts_at, ends_at });
  }
  return items;
}

export function countItemsOutsideDates(
  items: ScheduleItem[],
  dates: TournamentDates,
): number {
  return items.filter(
    (item) => scheduleItemProblem(item, dates) === "outside_dates",
  ).length;
}

export interface ScheduleDay {
  date: string;
  items: ScheduleItem[];
}

export function groupScheduleByDay(
  items: ScheduleItem[],
  timeZone: string,
): ScheduleDay[] {
  const days = new Map<string, ScheduleItem[]>();
  const sorted = [...items].sort(
    (a, b) =>
      instant(a.starts_at) - instant(b.starts_at) ||
      instant(a.ends_at) - instant(b.ends_at),
  );
  for (const item of sorted) {
    const date = toLocalDateTimeInput(item.starts_at, timeZone).slice(0, 10);
    const list = days.get(date) ?? [];
    list.push(item);
    days.set(date, list);
  }
  return [...days].map(([date, dayItems]) => ({ date, items: dayItems }));
}
