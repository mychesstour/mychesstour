import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Link } from "@/i18n/navigation";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import type {
  OrganizerTournament,
  OrganizerTournamentStatus,
} from "@/lib/tournaments/organizer-list";

const STATUS_CLASS: Record<OrganizerTournamentStatus, string> = {
  draft: "border-border bg-secondary text-muted-foreground",
  published: "border-success/20 bg-success/10 text-success",
  ongoing: "border-warning/20 bg-warning/15 text-warning",
  completed: "border-border bg-secondary text-muted-foreground",
  cancelled: "border-danger/20 bg-danger/15 text-danger",
};

function getActionConfig(status: OrganizerTournamentStatus): {
  label: "edit" | "manage" | "view";
  pathSuffix: string;
} {
  switch (status) {
    case "draft":
      return { label: "edit", pathSuffix: "/edit" };
    case "published":
    case "ongoing":
      return { label: "manage", pathSuffix: "" };
    case "completed":
    case "cancelled":
      return { label: "view", pathSuffix: "" };
  }
}

interface TournamentRowProps {
  tournament: OrganizerTournament;
  orgId: string;
}

function TournamentRow({ tournament: t, orgId }: TournamentRowProps) {
  const tDashboard = useTranslations("OrgDashboard");
  const tStatus = useTranslations("OrgTournamentStatus");
  const locale = useLocale();
  const actionConfig = getActionConfig(t.status);
  const basePath = `/my/organizations/${orgId}/tournaments/${t.id}`;
  const isDimmed = t.status === "completed" || t.status === "cancelled";

  return (
    <TableRow className={`duration-100 ${isDimmed ? "opacity-60" : ""}`}>
      <TableCell className="text-text-primary min-w-48 px-4 py-3 font-medium whitespace-normal">
        {t.name}
      </TableCell>
      <TableCell>
        {t.start_date
          ? formatCalendarDate(t.start_date, undefined, locale)
          : "—"}
      </TableCell>
      <TableCell className="tabular-nums">
        {t.max_participants === null
          ? t.current_participants
          : `${t.current_participants} / ${t.max_participants}`}
      </TableCell>
      <TableCell>
        <Badge variant="outline" className={STATUS_CLASS[t.status]}>
          {tStatus(t.status)}
        </Badge>
      </TableCell>
      <TableCell className="px-4 text-right">
        <Button variant="outline" size="sm" asChild>
          <Link
            href={`${basePath}${actionConfig.pathSuffix}`}
            aria-label={tDashboard("actionFor", {
              action: tDashboard(`action.${actionConfig.label}`),
              name: t.name,
            })}
          >
            {tDashboard(`action.${actionConfig.label}`)}
          </Link>
        </Button>
      </TableCell>
    </TableRow>
  );
}

export default function TournamentTable({
  tournaments,
  orgId,
}: {
  tournaments: OrganizerTournament[];
  orgId: string;
}) {
  const t = useTranslations("OrgDashboard");
  return (
    <div className="border-border overflow-hidden rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="px-4">{t("columns.tournament")}</TableHead>
            <TableHead>{t("columns.date")}</TableHead>
            <TableHead>{t("columns.registrations")}</TableHead>
            <TableHead>{t("columns.status")}</TableHead>
            <TableHead className="px-4">
              <span className="sr-only">{t("columns.action")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tournaments.map((tournament) => (
            <TournamentRow
              key={tournament.id}
              tournament={tournament}
              orgId={orgId}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
