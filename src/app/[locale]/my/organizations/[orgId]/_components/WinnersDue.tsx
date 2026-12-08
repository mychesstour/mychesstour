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
  if (tournaments.length === 0) return null;

  return (
    <section className="border-gold-dim bg-bg-raised mb-8 rounded-md border p-5">
      <h2 className="font-cinzel text-text-primary mb-2 text-base font-bold tracking-wide">
        Winners to enter
      </h2>
      <p className="font-lato text-text-secondary mb-4 text-sm">
        These tournaments have finished, but their winners haven&apos;t been
        entered yet.
      </p>
      <ul className="flex flex-col gap-3">
        {tournaments.map((t) => (
          <li
            key={t.tournament_id}
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="font-lato text-text-primary text-sm font-semibold">
                Enter the winners of {t.name}
              </p>
              <p className="font-lato text-text-muted mt-0.5 text-xs">
                Finished {formatCalendarDate(t.end_date)}
                {t.platform_prizes &&
                  " · the prize money is waiting for these entries"}
              </p>
            </div>
            <Link
              href={`/my/organizations/${organizationId}/tournaments/${t.tournament_id}#winners`}
              className="btn-primary shrink-0 rounded-md"
            >
              Enter Winners
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
