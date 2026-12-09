import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { formatCalendarDate } from "@/lib/tournaments/datetime";

export interface WinnersDueTournament {
  tournament_id: string;
  name: string;
  end_date: string;
  platform_prizes: boolean;
}

export default function WinnersDue({
  organizationId,
  tournaments,
}: {
  organizationId: string;
  tournaments: WinnersDueTournament[];
}) {
  const t = useTranslations("OrgDashboard.winners");
  const locale = useLocale();
  if (tournaments.length === 0) return null;

  return (
    <section className="border-gold-dim bg-bg-raised mb-8 rounded-md border p-5">
      <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-secondary mb-4 text-sm">{t("intro")}</p>
      <ul className="flex flex-col gap-3">
        {tournaments.map((due) => (
          <li
            key={due.tournament_id}
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="font-lato text-text-primary text-sm font-semibold">
                {t("enterFor", { name: due.name })}
              </p>
              <p className="font-lato text-text-muted mt-0.5 text-xs">
                {t(due.platform_prizes ? "finishedWaiting" : "finished", {
                  date: formatCalendarDate(due.end_date, undefined, locale),
                })}
              </p>
            </div>
            <Link
              href={`/my/organizations/${organizationId}/tournaments/${due.tournament_id}#winners`}
              className="btn-primary shrink-0 rounded-md"
            >
              {t("enter")}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
