import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { Tournament } from "../types";
import { formatRm, getStartingFee, spotsOf } from "../utils";
import { formatCalendarDateRange, resolveTimeZone } from "@/lib/tournaments/datetime";
import { useFormatLabel } from "./useFormatLabel";

interface Props {
  tournament: Tournament;
  dimmed?: boolean;
  /** ISO instant from the server, for what each fee costs now. */
  now: string;
}

export default function TournamentCard({
  tournament: t,
  dimmed = false,
  now,
}: Props) {
  const tr = useTranslations("Tournaments");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  const formatLabel = useFormatLabel();
  const spots = spotsOf(t);
  // The same price the tournament page leads with: a fee anyone can still
  // register at, not an under-12 fee (#258).
  const nowDate = new Date(now);
  const startingFee = getStartingFee(t.entry_fees, nowDate);
  const hasMultipleFees = t.entry_fees.length > 1;

  const formatType = t.format?.type ?? "";
  const rounds = t.format?.rounds;
  const timeBase = t.time_control?.base_minutes;
  const timeInc = t.time_control?.increment_seconds;
  const timeDelay = t.time_control?.delay_seconds;

  let spotsClass = "spots-available";

  if (spots?.left === 0) {
    spotsClass = "spots-full";
  } else if (spots && (spots.ratio <= 0.2 || spots.left <= 5)) {
    spotsClass = "spots-low";
  }

  return (
    <article className={`card tournament-card ${dimmed ? "opacity-50" : ""}`}>
      {/* Body */}
      <div className="flex h-full flex-col p-4">
        {/* Format + rating + spots badges */}
        <div className="mb-2 flex flex-wrap gap-1.5">
          <span className="badge-format">{formatLabel(formatType)}</span>
          {t.is_fide_rated && <span className="badge-fide">FIDE</span>}
          {t.is_national_rated && (
            <span className="badge-national">{tChess("national")}</span>
          )}
          {!t.is_fide_rated && !t.is_national_rated && (
            <span className="badge-unrated">{tChess("unrated")}</span>
          )}
          {spots && (
            <span className={`spots ${spotsClass}`}>
              {spots.left === 0
                ? tr("full")
                : tr("spotsLeft", { count: spots.left })}
            </span>
          )}
        </div>

        {/* Title */}
        <h3 className="font-cinzel text-text-primary mb-2 text-sm leading-tight font-semibold">
          {t.name}
        </h3>

        {/* Meta */}
        <div className="text-text-secondary font-lato mb-3 flex flex-col gap-1 text-sm">
          <span className="flex items-baseline gap-1.5">
            <span className="w-4 shrink-0 text-center">📅</span>
            <span>
              {formatCalendarDateRange(
                t.start_date,
                t.end_date,
                resolveTimeZone(t.timezone),
                locale,
              )}
            </span>
          </span>
          <span className="flex items-baseline gap-1.5">
            <span className="w-4 shrink-0 text-center">📍</span>
            <span>
              {t.venue.name}, {t.venue.state}
            </span>
          </span>
          {timeBase !== undefined ? (
            <span className="flex items-baseline gap-1.5">
              <span className="w-4 shrink-0 text-center">⏱️</span>
              <span>
                {tChess("timeControl", {
                  base: timeBase,
                  increment: timeInc ?? 0,
                  delay: timeDelay ?? 0,
                })}
              </span>
            </span>
          ) : null}
          {rounds !== undefined ? (
            <span className="flex items-baseline gap-1.5">
              <span className="w-4 shrink-0 text-center">🥊</span>
              <span>{tChess("rounds", { count: rounds })}</span>
            </span>
          ) : null}
        </div>

        {/* Footer: price + CTA */}
        <div className="border-border mt-auto flex items-center justify-between border-t pt-3">
          <div>
            {hasMultipleFees && (
              <small className="text-text-muted font-lato ml-1 text-xs">
                {tr("startingFrom")}{" "}
              </small>
            )}
            <span className="font-cinzel text-text-primary text-lg font-bold">
              {formatRm(startingFee.amount_cents, locale)}
            </span>
          </div>

          <Link href={`/tournaments/${t.slug}`} className="card-btn-view">
            {tr("view")}
          </Link>
        </div>
      </div>
    </article>
  );
}
