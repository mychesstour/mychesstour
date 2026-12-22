export const ARCHIVE_PAGE_SIZE = 24;
export const ARCHIVE_FORMATS = ["rapid", "blitz", "classical"] as const;

export interface ArchiveFilters {
  q: string;
  state: string;
  format: string;
  year: number | null;
  page: number;
}

interface ArchivedTournament {
  id: string;
  slug: string;
  name: string;
  venue: { name: string; state: string; country: string };
  timezone: string;
  start_date: string;
  end_date: string;
  format: unknown;
  time_control: unknown;
  is_fide_rated: boolean;
  is_national_rated: boolean;
  organization_name: string | null;
}

export interface ArchivePage {
  tournaments: ArchivedTournament[];
  total: number;
  page: number;
  pageCount: number;
}

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function read(params: Params, key: string): string {
  const value =
    params instanceof URLSearchParams ? params.get(key) : params[key];
  return (Array.isArray(value) ? value[0] : (value ?? "")).trim();
}

export function parseArchiveFilters(params: Params): ArchiveFilters {
  const year = Number(read(params, "year"));
  const page = Number(read(params, "page"));
  const format = read(params, "format").toLowerCase();
  return {
    q: read(params, "q").slice(0, 100),
    state: read(params, "state").slice(0, 50),
    format: (ARCHIVE_FORMATS as readonly string[]).includes(format)
      ? format
      : "",
    year: Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null,
    page: Number.isInteger(page) && page >= 1 ? Math.min(page, 1000) : 1,
  };
}
