import { useTranslations } from "next-intl";
import { CircleFlag } from "react-circle-flags";
import { FemaleIcon, MaleIcon } from "@/app/components/Icons";
import { countryByCode } from "@/lib/reference/countries";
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
      <span className="inline-flex align-middle" title={t("gender.male")}>
        <MaleIcon />
        <span className="sr-only">{t("gender.male")}</span>
      </span>
    );
  if (gender === "female")
    return (
      <span className="inline-flex align-middle" title={t("gender.female")}>
        <FemaleIcon />
        <span className="sr-only">{t("gender.female")}</span>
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
              ? "grid-cols-[auto_auto_minmax(10rem,1fr)_repeat(5,auto)]"
              : "grid-cols-[auto_auto_minmax(10rem,1fr)_repeat(3,auto)]"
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
                  <div role="columnheader" className="text-right">{t("nationalId")}</div>
                  <div role="columnheader" className="text-right">{t("nationalRating")}</div>
                </>
              )}
              <div role="columnheader" className="text-center">{t("gender")}</div>
            </div>
          </div>
          <div role="rowgroup" className={SUBGRID}>
            {startingRank.map((player) => {
              const country = countryByCode(player.nationality);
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
                        title={country.name}
                      >
                        <CircleFlag
                          countryCode={country.alpha2.toLowerCase()}
                          height={18}
                          className="size-5"
                          title={country.name}
                          alt=""
                          aria-hidden="true"
                        />
                        <span className="sr-only">{country.name}</span>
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
                      {player.title && (
                        <span className="font-cinzel text-xs font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-gold-ghost text-gold-bright border border-gold-dim">
                          {player.title}
                        </span>
                      )}
                      <span className="font-lato text-sm text-text-body">
                        {player.name}
                      </span>
                    </div>
                  </div>
                  <div role="cell" className="text-right">
                    {player.fide_id != null ? (
                      <a
                        href={`https://ratings.fide.com/profile/${player.fide_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-lato text-xs text-gold-muted hover:text-gold-bright transition-colors"
                      >
                        {player.fide_id}
                      </a>
                    ) : (
                      <span className="text-text-disabled">—</span>
                    )}
                  </div>
                  <div role="cell" className="text-right">
                    {player.fide_rating != null ? (
                      <span className="font-cinzel font-semibold text-text-primary">
                        {player.fide_rating}
                      </span>
                    ) : (
                      <span className="text-text-disabled">—</span>
                    )}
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
                        {player.national_rating != null ? (
                          <span className="font-cinzel font-semibold text-text-primary">
                            {player.national_rating}
                          </span>
                        ) : (
                          <span className="text-text-disabled">—</span>
                        )}
                      </div>
                    </>
                  )}
                  <div role="cell" className="text-center">
                    <GenderIcon gender={player.gender} />
                  </div>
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
