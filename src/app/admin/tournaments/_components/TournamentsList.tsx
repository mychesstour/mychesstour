import Form from "next/form";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  ADMIN_TOURNAMENTS_PAGE_SIZE,
  type AdminTournament,
  type AdminTournamentFilters,
} from "@/services/tournaments/admin-list";
import TournamentsTable, {
  TOURNAMENT_STATUS,
} from "@/app/admin/_components/TournamentsTable";
import { listHref, TOURNAMENT_STATUSES } from "../filters";

const TABS = [
  { status: null, label: "All" },
  ...TOURNAMENT_STATUSES.map((status) => ({
    status,
    label: TOURNAMENT_STATUS[status].label,
  })),
];

function PageLink({
  href,
  label,
  children,
}: {
  href: string | null;
  label: string;
  children: React.ReactNode;
}) {
  if (!href) {
    return (
      <Button variant="outline" size="icon-sm" aria-label={label} disabled>
        {children}
      </Button>
    );
  }
  return (
    <Button variant="outline" size="icon-sm" asChild>
      <Link href={href} aria-label={label}>
        {children}
      </Link>
    </Button>
  );
}

export default function TournamentsList({
  filters,
  result,
}: {
  filters: AdminTournamentFilters;
  result: { tournaments: AdminTournament[]; total: number } | null;
}) {
  const { query, status, page } = filters;
  const pages = result
    ? Math.max(1, Math.ceil(result.total / ADMIN_TOURNAMENTS_PAGE_SIZE))
    : 1;
  const filtered = query !== "" || status !== null;

  return (
    <div className="flex flex-col gap-4 px-4 py-6 lg:px-6">
      <div>
        <h1 className="text-2xl font-bold">Tournaments</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Every tournament on the platform, newest first.
        </p>
      </div>

      <div className="@container/main">
        <div className="flex flex-col gap-3 @3xl/main:flex-row @3xl/main:items-center @3xl/main:justify-between">
          <nav
            aria-label="Filter by status"
            className="bg-muted text-muted-foreground inline-flex h-9 w-fit items-center rounded-lg p-[3px]"
          >
            {TABS.map((tab) => (
              <Link
                key={tab.label}
                href={listHref({ query, status: tab.status, page: 1 })}
                aria-current={tab.status === status ? "true" : undefined}
                className={cn(
                  "hover:text-foreground focus-visible:ring-ring inline-flex h-full items-center rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-2",
                  tab.status === status &&
                    "bg-background text-foreground shadow-sm",
                )}
              >
                {tab.label}
              </Link>
            ))}
          </nav>

          <Form
            key={`${status}:${query}`}
            action="/admin/tournaments"
            role="search"
            className="flex items-center gap-2"
          >
            {status && <input type="hidden" name="status" value={status} />}
            <Input
              type="search"
              name="q"
              defaultValue={query}
              maxLength={100}
              placeholder="Search by name"
              aria-label="Search tournaments by name"
              className="@3xl/main:w-64"
            />
            <Button type="submit" variant="outline">
              <Search aria-hidden="true" />
              Search
            </Button>
          </Form>
        </div>
      </div>

      {!result ? (
        <p
          role="alert"
          className="border-danger/30 bg-danger/10 text-danger rounded-lg border px-4 py-3 text-sm"
        >
          Couldn&apos;t load the tournaments. Refresh the page to try again.
        </p>
      ) : result.tournaments.length === 0 ? (
        <div className="border-border text-muted-foreground rounded-lg border border-dashed px-4 py-12 text-center text-sm">
          <p>
            {filtered
              ? "No tournaments match your search."
              : "No tournaments on the platform yet."}
          </p>
          {filtered && (
            <Button variant="link" asChild>
              <Link href="/admin/tournaments">Show all tournaments</Link>
            </Button>
          )}
        </div>
      ) : (
        <>
          <TournamentsTable tournaments={result.tournaments} />
          <div className="flex items-center justify-between gap-4 text-sm">
            <p className="text-muted-foreground">
              {result.total === 1
                ? "1 tournament"
                : `${result.total} tournaments`}
            </p>
            <nav aria-label="Pages" className="flex items-center gap-2">
              <span className="mr-2 font-medium">
                Page {page} of {pages}
              </span>
              <PageLink
                label="Previous page"
                href={
                  page > 1 ? listHref({ ...filters, page: page - 1 }) : null
                }
              >
                <ChevronLeft aria-hidden="true" />
              </PageLink>
              <PageLink
                label="Next page"
                href={
                  page < pages ? listHref({ ...filters, page: page + 1 }) : null
                }
              >
                <ChevronRight aria-hidden="true" />
              </PageLink>
            </nav>
          </div>
        </>
      )}
    </div>
  );
}
