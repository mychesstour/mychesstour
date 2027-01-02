import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  AdminTournament,
  TournamentStatus,
} from "@/services/tournaments/admin-list";

export const TOURNAMENT_STATUS: Record<
  TournamentStatus,
  { label: string; className: string }
> = {
  draft: {
    label: "Draft",
    className: "border-border bg-secondary text-muted-foreground",
  },
  published: {
    label: "Published",
    className: "border-success/20 bg-success/10 text-success",
  },
  cancelled: {
    label: "Cancelled",
    className: "border-danger/20 bg-danger/15 text-danger",
  },
};

function formatDate(date: string | null): string {
  if (!date) return "Not set";
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function participants(tournament: AdminTournament): string {
  if (tournament.status === "cancelled") return "–";
  return tournament.max_participants === null
    ? `${tournament.current_participants}, no limit`
    : `${tournament.current_participants} / ${tournament.max_participants}`;
}

export default function TournamentsTable({
  tournaments,
}: {
  tournaments: AdminTournament[];
}) {
  return (
    <div className="border-border overflow-hidden rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="px-4">Tournament</TableHead>
            <TableHead>Organizer</TableHead>
            <TableHead>Starts</TableHead>
            <TableHead>Participants</TableHead>
            <TableHead className="px-4">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tournaments.map((tournament) => {
            const status = TOURNAMENT_STATUS[tournament.status];
            return (
              <TableRow key={tournament.id}>
                <TableCell className="max-w-72 truncate px-4 py-3">
                  <Link
                    href={`/admin/tournaments/${tournament.id}`}
                    className="text-text-primary hover:text-gold-bright font-medium hover:underline"
                  >
                    {tournament.name}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground max-w-56 truncate">
                  {tournament.organization_name ?? "–"}
                </TableCell>
                <TableCell>{formatDate(tournament.start_date)}</TableCell>
                <TableCell className="tabular-nums">
                  {participants(tournament)}
                </TableCell>
                <TableCell className="px-4">
                  <Badge variant="outline" className={status.className}>
                    {status.label}
                  </Badge>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
