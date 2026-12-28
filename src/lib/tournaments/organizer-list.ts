import {
  getTodayInTimeZone,
  getTournamentDateState,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";

const ORGANIZER_PAGE_SIZE = 20;

export const ORGANIZER_TOURNAMENT_STATUSES = [
  "published",
  "ongoing",
  "draft",
  "completed",
  "cancelled",
] as const;

export type OrganizerTournamentStatus =
  (typeof ORGANIZER_TOURNAMENT_STATUSES)[number];

export interface OrganizerTournament {
  id: string;
  name: string;
  start_date: string | null;
  current_participants: number;
  max_participants: number | null;
  status: OrganizerTournamentStatus;
}

export interface OrganizerListFilters {
  q: string;
  status: OrganizerTournamentStatus | "";
  page: number;
}

export interface OrganizerTournamentPage {
  organization: { id: string; name: string };
  tournaments: OrganizerTournament[];
  total: number;
  page: number;
  pageCount: number;
}

export const ORGANIZER_LIST_COLUMNS =
  "id, name, start_date, end_date, timezone, max_participants, status, created_at";

interface StoredTournament {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  timezone: string;
  max_participants: number | null;
  status: "draft" | "published" | "cancelled";
  created_at: string;
}

type ListedTournament = Omit<StoredTournament, "status"> & {
  status: OrganizerTournamentStatus;
};

const ATTENTION_RANK: Readonly<Record<OrganizerTournamentStatus, number>> = {
  ongoing: 0,
  published: 0,
  draft: 1,
  completed: 2,
  cancelled: 3,
};

function statusOf(
  tournament: StoredTournament,
  now: Date,
): OrganizerTournamentStatus {
  if (tournament.status !== "published") return tournament.status;
  const state = getTournamentDateState(
    tournament.start_date,
    tournament.end_date,
    getTodayInTimeZone(resolveTimeZone(tournament.timezone), now),
  );
  return state === "upcoming" ? "published" : state;
}

function compareText(a: string | null, b: string | null): number {
  const [left, right] = [a ?? "", b ?? ""];
  return left < right ? -1 : left > right ? 1 : 0;
}

function byAttention(a: ListedTournament, b: ListedTournament): number {
  const rank = ATTENTION_RANK[a.status] - ATTENTION_RANK[b.status];
  if (rank !== 0) return rank;
  const newestFirst = compareText(b.created_at, a.created_at);
  if (a.status === "draft") return newestFirst;
  const soonestFirst = compareText(a.start_date, b.start_date);
  return (
    (ATTENTION_RANK[a.status] === 0 ? soonestFirst : -soonestFirst) ||
    newestFirst
  );
}

export function sortForOrganizer(
  tournaments: readonly StoredTournament[],
  now: Date = new Date(),
): ListedTournament[] {
  return tournaments
    .map((tournament) => ({ ...tournament, status: statusOf(tournament, now) }))
    .sort(byAttention);
}

export function pageForOrganizer(
  tournaments: readonly ListedTournament[],
  { q, status, page }: OrganizerListFilters,
): {
  rows: ListedTournament[];
  total: number;
  page: number;
  pageCount: number;
} {
  const query = q.toLowerCase();
  const matching = tournaments.filter(
    (tournament) =>
      (!status || tournament.status === status) &&
      tournament.name.toLowerCase().includes(query),
  );
  const pageCount = Math.max(
    1,
    Math.ceil(matching.length / ORGANIZER_PAGE_SIZE),
  );
  const current = Math.min(page, pageCount);
  const start = (current - 1) * ORGANIZER_PAGE_SIZE;
  return {
    rows: matching.slice(start, start + ORGANIZER_PAGE_SIZE),
    total: matching.length,
    page: current,
    pageCount,
  };
}

export function toOrganizerTournament(
  tournament: ListedTournament,
  counts: Readonly<Record<string, number>>,
): OrganizerTournament {
  return {
    id: tournament.id,
    name: tournament.name,
    start_date: tournament.start_date,
    current_participants: counts[tournament.id] ?? 0,
    max_participants: tournament.max_participants,
    status: tournament.status,
  };
}

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function read(params: Params, key: string): string {
  const value =
    params instanceof URLSearchParams ? params.get(key) : params[key];
  return (Array.isArray(value) ? value[0] : (value ?? "")).trim();
}

export function parseOrganizerListFilters(
  params: Params,
): OrganizerListFilters {
  const status = read(params, "status");
  const page = Number(read(params, "page"));
  return {
    q: read(params, "q").slice(0, 100),
    status:
      ORGANIZER_TOURNAMENT_STATUSES.find((known) => known === status) ?? "",
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

export function organizerListQuery({
  q,
  status,
  page,
}: OrganizerListFilters): string {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `?${query}` : "";
}
