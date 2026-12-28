import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import type {
  OrganizerTournament,
  OrganizerTournamentStatus,
} from "@/lib/tournaments/organizer-list";

const STATUS_CLASS: Record<OrganizerTournamentStatus, string> = {
  draft: "bg-bg-raised text-text-muted border border-border",
  published: "bg-success/10 text-success border border-success/20",
  ongoing: "bg-warning/15 text-warning border border-warning/20",
  completed: "bg-bg-raised text-text-muted border border-border",
  cancelled: "bg-danger/15 text-danger border border-danger/20",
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
    <tr
      className={`border-border hover:bg-bg-raised border-b transition-colors duration-100 last:border-b-0 ${isDimmed ? "opacity-60" : ""}`}
    >
      <td className="px-5 py-3.5">
        <span className="font-lato text-text-primary text-sm font-semibold">
          {t.name}
        </span>
      </td>
      <td className="px-5 py-3.5 whitespace-nowrap">
        <span className="font-lato text-text-secondary text-sm">
          {t.start_date
            ? formatCalendarDate(t.start_date, undefined, locale)
            : "—"}
        </span>
      </td>
      <td className="px-5 py-3.5 whitespace-nowrap">
        <span className="font-lato text-text-secondary text-sm">
          {t.max_participants === null
            ? t.current_participants
            : `${t.current_participants} / ${t.max_participants}`}
        </span>
      </td>
      <td className="px-5 py-3.5">
        <span
          className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest whitespace-nowrap uppercase ${STATUS_CLASS[t.status]}`}
        >
          {tStatus(t.status)}
        </span>
      </td>
      <td className="px-5 py-3.5 text-right">
        <Link
          href={`${basePath}${actionConfig.pathSuffix}`}
          className="font-cinzel text-gold-bright border-gold-bright/40 hover:border-gold-bright hover:bg-int-gold-bg inline-flex cursor-pointer items-center rounded-md border bg-transparent px-3 py-1.5 text-xs font-bold tracking-widest uppercase transition duration-150"
        >
          {tDashboard(`action.${actionConfig.label}`)}
        </Link>
      </td>
    </tr>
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
    <div className="card overflow-hidden overflow-x-auto">
      <table className="w-full min-w-150 border-collapse">
        <thead>
          <tr className="border-border bg-bg-raised border-b">
            <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest uppercase">
              {t("columns.tournament")}
            </th>
            <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
              {t("columns.date")}
            </th>
            <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest whitespace-nowrap uppercase">
              {t("columns.registrations")}
            </th>
            <th className="font-cinzel text-text-muted px-5 py-3 text-left text-xs font-semibold tracking-widest uppercase">
              {t("columns.status")}
            </th>
            <th className="px-5 py-3" />
          </tr>
        </thead>
        <tbody>
          {tournaments.map((tournament) => (
            <TournamentRow
              key={tournament.id}
              tournament={tournament}
              orgId={orgId}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
