import { useLocale, useTranslations } from "next-intl";
import { CircleFlag } from "react-circle-flags";
import { FemaleIcon, MaleIcon } from "@/app/components/Icons";
import { countryByCode, countryName } from "@/lib/reference/countries";
import { Link } from "@/i18n/navigation";
import type { StartingRankPlayer } from "../types";

const SUBGRID = "col-span-full grid grid-cols-subgrid";

interface Props {
  startingRank: StartingRankPlayer[] | null;
  canViewStartingRank: boolean;
  tournamentStarted: boolean;
  isAuthenticated: boolean;
  isNationalRated: boolean;
}

function AccessMessage({
  tournamentStarted,
  isAuthenticated,
}: {
  tournamentStarted: boolean;
  isAuthenticated: boolean;
}) {
  const t = useTranslations("StartingRank");
  if (tournamentStarted) return null;

  const message = isAuthenticated ? t("registerToView") : t("signInToView");

  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="text-4xl mb-4 opacity-20">♟</div>
      <p className="font-lato text-sm text-text-muted leading-relaxed max-w-sm">
        {message}
      </p>
    </div>
  );
}

function EmptyState() {
  const t = useTranslations("StartingRank");
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="text-4xl mb-4 opacity-20">♟</div>
      <p className="font-lato text-sm text-text-muted leading-relaxed">
        {t("empty")}
      </p>
    </div>
  );
}

function GenderIcon({ gender }: { gender: "male" | "female" | null }) {
  const t = useTranslations("Chess");
  if (gender === "male")
    return (
      <span className="inline-flex shrink-0" title={t("gender.male")}>
        <MaleIcon />
        <span className="sr-only">{t("gender.male")}</span>
      </span>
    );
  if (gender === "female")
    return (
      <span className="inline-flex shrink-0" title={t("gender.female")}>
        <FemaleIcon />
        <span className="sr-only">{t("gender.female")}</span>
      </span>
    );
  return null;
}

function Rating({ id, rating }: { id: number | null; rating: number | null }) {
  const t = useTranslations("StartingRank");
  if (rating != null)
    return (
      <span className="font-cinzel font-semibold text-text-primary">
        {rating}
      </span>
    );
  if (id != null)
    return (
      <span className="font-lato text-xs whitespace-nowrap text-text-muted">
        {t("unrated")}
      </span>
    );
  return <span className="text-text-disabled">—</span>;
}

export default function StartingRankTab({
  startingRank,
  canViewStartingRank,
  tournamentStarted,
  isAuthenticated,
  isNationalRated,
}: Props) {
  const locale = useLocale();
  const t = useTranslations("StartingRank");
  if (!canViewStartingRank) {
    return (
      <AccessMessage
        tournamentStarted={tournamentStarted}
        isAuthenticated={isAuthenticated}
      />
    );
  }

  if (!startingRank || startingRank.length === 0) {
    return <EmptyState />;
  }

  return (
    <div>
      <div className="overflow-x-auto">
        <div
          role="table"
          className={`grid gap-x-6 text-sm ${
            isNationalRated
              ? "grid-cols-[auto_auto_minmax(10rem,1fr)_repeat(4,auto)]"
              : "grid-cols-[auto_auto_minmax(10rem,1fr)_repeat(2,auto)]"
          }`}
        >
          <div role="rowgroup" className={SUBGRID}>
            <div
              role="row"
              className={`${SUBGRID} font-cinzel text-text-muted py-2 text-xs font-bold tracking-widest whitespace-nowrap uppercase`}
            >
              <div role="columnheader">#</div>
              <div role="columnheader">{t("nationality")}</div>
              <div role="columnheader">{t("name")}</div>
              <div role="columnheader" className="text-right">{t("fideId")}</div>
              <div role="columnheader" className="text-right">{t("fideRating")}</div>
              {isNationalRated && (
                <>
                  <div role="columnheader" className="text-right">{t("nationalRatingId")}</div>
                  <div role="columnheader" className="text-right">{t("nationalRating")}</div>
                </>
              )}
            </div>
          </div>
          <div role="rowgroup" className={SUBGRID}>
            {startingRank.map((player) => {
              const country = countryByCode(player.nationality);
              const countryLabel = countryName(country?.alpha2, locale) ?? undefined;
              return (
                <div
                  key={player.player_id}
                  role="row"
                  className={`${SUBGRID} border-border items-center border-t py-2`}
                >
                  <div role="cell">
                    <span className="font-cinzel text-sm font-semibold text-text-muted">
                      {player.rank}
                    </span>
                  </div>
                  <div role="cell">
                    {country ? (
                      <span
                        className="inline-flex align-middle"
                        title={countryLabel}
                      >
                        <CircleFlag
                          countryCode={country.alpha2.toLowerCase()}
                          height={18}
                          className="size-5"
                          title={countryLabel}
                          alt=""
                          aria-hidden="true"
                        />
                        <span className="sr-only">{countryLabel}</span>
                      </span>
                    ) : player.nationality ? (
                      <span className="font-lato text-xs text-text-muted">
                        {player.nationality}
                      </span>
                    ) : (
                      <span className="text-text-disabled">—</span>
                    )}
                  </div>
                  <div role="cell">
                    <div className="flex items-center gap-2">
                      <GenderIcon gender={player.gender} />
                      {player.title && (
                        <span className="font-cinzel text-xs font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-gold-ghost text-gold-bright border border-gold-dim">
                          {player.title}
                        </span>
                      )}
                      <Link
                        href={`/players/${player.player_id}`}
                        prefetch={false}
                        className="font-lato text-sm text-text-body underline decoration-border underline-offset-4 transition-colors hover:text-gold-bright hover:decoration-gold-bright"
                      >
                        {player.name}
                      </Link>
                    </div>
                  </div>
                  <div role="cell" className="text-right">
                    {player.fide_id == null ? (
                      <span className="text-text-disabled">—</span>
                    ) : player.fide_rating_verified ? (
                      <a
                        href={`https://ratings.fide.com/profile/${player.fide_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-lato text-xs text-gold-muted hover:text-gold-bright transition-colors"
                      >
                        {player.fide_id}
                      </a>
                    ) : (
                      <span className="font-lato text-xs text-text-body">
                        {player.fide_id}
                      </span>
                    )}
                  </div>
                  <div role="cell" className="text-right">
                    <Rating id={player.fide_id} rating={player.fide_rating} />
                  </div>
                  {isNationalRated && (
                    <>
                      <div role="cell" className="text-right">
                        {player.national_rating_id != null ? (
                          <span className="font-lato text-xs text-text-body">
                            {player.national_rating_id}
                          </span>
                        ) : (
                          <span className="text-text-disabled">—</span>
                        )}
                      </div>
                      <div role="cell" className="text-right">
                        <Rating
                          id={player.national_rating_id}
                          rating={player.national_rating}
                        />
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <p className="font-lato text-xs text-text-muted mt-4 text-right">
        {t("registeredCount", { count: startingRank.length })}
      </p>
    </div>
  );
}
