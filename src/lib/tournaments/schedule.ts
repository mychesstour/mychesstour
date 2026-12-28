import { addCalendarDays } from "@/lib/tournaments/datetime";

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
}

const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?/;

export function wallClock(value: string): string | null {
  const match = WALL_CLOCK.exec(value);
  if (!match) return null;
  const normalized = `${match[1]}T${match[2]}${match[3] ?? ":00"}`;
  return Number.isNaN(Date.parse(`${normalized}Z`)) ? null : normalized;
}

export function scheduleItemProblem(
  item: ScheduleItem,
  { startDate, endDate }: TournamentDates,
): ScheduleItemProblem | null {
  const title = item.title.trim();
  if (!title || title.length > SCHEDULE_TITLE_MAX) return "title";
  const starts = wallClock(item.starts_at);
  const ends = wallClock(item.ends_at);
  if (!starts || !ends) return "times";
  if (ends < starts) return "order";
  const first = `${startDate}T00:00:00`;
  const last = `${addCalendarDays(endDate, 1)}T00:00:00`;
  if (starts < first || ends > last) return "outside_dates";
  return null;
}

export function scheduleOverlaps<
  T extends Pick<ScheduleItem, "starts_at" | "ends_at">,
>(items: readonly T[]): { item: T; earlier: T }[] {
  const overlaps: { item: T; earlier: T }[] = [];
  let latest: T | null = null;
  for (const item of [...items].sort(byTime)) {
    if (latest && sortKey(item.starts_at) < sortKey(latest.ends_at)) {
      overlaps.push({ item, earlier: latest });
    }
    if (!latest || sortKey(item.ends_at) > sortKey(latest.ends_at)) {
      latest = item;
    }
  }
  return overlaps;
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

export function sameSchedule(
  a: readonly ScheduleItem[],
  b: readonly ScheduleItem[],
): boolean {
  const keys = (items: readonly ScheduleItem[]) =>
    items
      .map((item) =>
        JSON.stringify([
          sortKey(item.starts_at),
          sortKey(item.ends_at),
          item.title.trim(),
        ]),
      )
      .sort()
      .join();
  return keys(a) === keys(b);
}

export interface ScheduleDay {
  date: string;
  items: ScheduleItem[];
}

function sortKey(value: string): string {
  return wallClock(value) ?? value;
}

function byTime(
  a: Pick<ScheduleItem, "starts_at" | "ends_at">,
  b: Pick<ScheduleItem, "starts_at" | "ends_at">,
): number {
  return (
    sortKey(a.starts_at).localeCompare(sortKey(b.starts_at)) ||
    sortKey(a.ends_at).localeCompare(sortKey(b.ends_at))
  );
}

export function groupScheduleByDay(items: ScheduleItem[]): ScheduleDay[] {
  const days = new Map<string, ScheduleItem[]>();
  for (const item of [...items].sort(byTime)) {
    const date = sortKey(item.starts_at).slice(0, 10);
    const list = days.get(date) ?? [];
    list.push(item);
    days.set(date, list);
  }
  return [...days].map(([date, dayItems]) => ({ date, items: dayItems }));
}
