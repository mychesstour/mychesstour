import {
  ageCountingOf,
  earliestBirthDate,
  latestBirthDate,
} from "@/lib/tournaments/age-cutoff";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type {
  TournamentDetail as TournamentDetailType,
  StartingRankPlayer,
} from "../types";
import {
  formatRm,
  getStartingFee,
  listFeeRows,
  spotsOf,
} from "../../utils";
import {
  formatCalendarDate,
  formatCalendarDateRange,
  formatInstantDate,
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { countryName } from "@/lib/reference/countries";
import { registrationStatus as computeRegistrationStatus } from "@/lib/tournaments/registration-status";
import TournamentTabs from "./TournamentTabs";
import StartingRankTab from "./StartingRankTab";
import WinnersTab from "./WinnersTab";
import type { PublicPrizeWinner } from "@/services/prizes/public-winners";
import OkuPrizeNote from "@/app/[locale]/tournaments/_components/OkuPrizeNote";
import {
  isSpecialCategory,
  placementLabel,
  type PrizeInput,
} from "@/lib/tournaments/prizes";
import { useFeeDescriber } from "../../_components/useFeeDescriber";
import { useFormatLabel } from "../../_components/useFormatLabel";
import ScheduleList from "../../_components/ScheduleList";

function capitalise(s: string): string {
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

// ── Sub-sections ──────────────────────────────────────────────

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-border border-t pt-4">
      <h2 className="font-cinzel text-text-primary mb-2 text-lg font-semibold tracking-wider">
        {title}
      </h2>
      {children}
    </section>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase">
        {label}
      </dt>
      <dd className="font-lato text-text-body text-sm">{value}</dd>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────

interface Props {
  tournament: TournamentDetailType;
  isAuthenticated: boolean;
  registrationStatus?: string | null;
  dependentToRegisterId?: string | null;
  canViewStartingRank: boolean;
  startingRank: StartingRankPlayer[] | null;
  winners?: PublicPrizeWinner[];
  /**
   * ISO instant from the server: which fee tiers have ended is judged against
   * it, so the page renders the same on the server and in the browser.
   */
  now: string;
}

export default function TournamentDetail({
  tournament: t,
  isAuthenticated,
  registrationStatus = null,
  dependentToRegisterId = null,
  canViewStartingRank,
  startingRank,
  winners = [],
  now,
}: Props) {
  const tr = useTranslations("TournamentDetail");
  const tChess = useTranslations("Chess");
  const tTournaments = useTranslations("Tournaments");
  const tCommon = useTranslations("Common");
  const locale = useLocale();
  const formatLabel = useFormatLabel();
  const money = (cents: number) => formatRm(cents, locale);
  const describe = useFeeDescriber(t.timezone);
  const genderLabel = (gender: string) =>
    gender === "male" || gender === "female"
      ? tChess(`gender.${gender}`)
      : capitalise(gender);
  // Every date on this page is the venue's, shown in the venue's zone to every
  // viewer — a Bangkok event reads in ICT whether you open it from KL or Lisbon.
  const timeZone = resolveTimeZone(t.timezone);
  const instant = (iso: string) =>
    formatInstantDate(iso, timeZone, { locale });
  const spots = spotsOf(t);
  const isFull = spots?.left === 0;
  const nowDate = new Date(now);
  // At their price now, cheapest first (#353).
  const feeRows = listFeeRows(t.entry_fees, nowDate);
  // What anyone can register at now, not a restricted fee (#258).
  const startingFee = getStartingFee(t.entry_fees, nowDate);
  // registration_closed_at is the effective close time (deadline by default,
  // earlier if the organizer closed registration early).
  const { isClosed: isRegistrationClosed, closedEarly } =
    computeRegistrationStatus(
      t.registration_closed_at,
      t.registration_deadline,
      nowDate,
    );
  // "Started" is a calendar question at the venue: the starting rank opens when
  // the start date has arrived there, not when it arrives for the reader.
  const tournamentStarted = t.start_date <= getTodayInTimeZone(timeZone);

  const bornLimit = (
    limit: typeof earliestBirthDate,
    age: number | null | undefined,
  ) =>
    age != null && t.age_cutoff
      ? formatCalendarDate(limit(age, ageCountingOf(t)), undefined, locale)
      : null;
  const bornFrom = bornLimit(earliestBirthDate, t.restrictions?.max_age);
  const bornUntil = bornLimit(latestBirthDate, t.restrictions?.min_age);
  const born =
    bornFrom && bornUntil
      ? tr("bornBetween", { from: bornFrom, to: bornUntil })
      : bornFrom
        ? tr("bornFrom", { date: bornFrom })
        : bornUntil && tr("bornUntil", { date: bornUntil });

  const prizeCategories = (t.prizes ?? []).filter(
    (c) => !isSpecialCategory(c) && c.prizes.length > 0,
  );
  const specialPrizes = (t.prizes ?? []).filter(isSpecialCategory);
  const prizeValue = (prize: PrizeInput) =>
    [
      prize.cash_cents ? money(prize.cash_cents) : null,
      ...prize.items
        .filter((item) => item !== "other")
        .map((item) => tr(`prizeItems.${item}`)),
      prize.description,
    ]
      .filter(Boolean)
      .join(" · ");

  const systemKey = (
    {
      swiss: "swiss",
      round_robin: "roundRobin",
      knockout: "knockout",
    } as const
  )[t.format?.system as "swiss" | "round_robin" | "knockout"];

  let spotsClass = "text-gold-bright";
  if (isFull) spotsClass = "text-red-500";
  else if (spots && spots.ratio <= 0.2) spotsClass = "text-amber-400";

  const orgLinks =
    t.organization?.links && Array.isArray(t.organization.links)
      ? (t.organization.links as Array<{ url: string; label: string }>)
      : [];

  const detailsContent = (
    <div className="grid grid-cols-1 items-start gap-8 md:grid-cols-[1fr_340px]">
      {/* ── Left: scrollable detail ── */}
      <div className="flex flex-col gap-4">
        {/* Tournament Details */}
        <Section title={tr("details")}>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <InfoRow
              label={tr("date")}
              value={formatCalendarDateRange(
                t.start_date,
                t.end_date,
                timeZone,
                locale,
              )}
            />
            <InfoRow
              label={tr("venue")}
              value={
                <>
                  {t.venue.name}, {t.venue.state}
                  {t.venue.city && (
                    <span className="text-text-muted mt-0.5 block text-sm">
                      {t.venue.city}
                    </span>
                  )}
                </>
              }
            />
            <InfoRow
              label={tr("format")}
              value={[
                systemKey ? tChess(`systems.${systemKey}`) : t.format?.system,
                tChess("rounds", { count: t.format?.rounds ?? 0 }),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            <InfoRow
              label={tr("timeControl")}
              value={
                t.time_control
                  ? tChess("timeControl", {
                      base: t.time_control.base_minutes,
                      increment: t.time_control.increment_seconds,
                      delay: t.time_control.delay_seconds,
                    })
                  : "—"
              }
            />
            <InfoRow
              label={tr("deadline")}
              value={instant(t.registration_deadline)}
            />
            <InfoRow
              label={tr("capacity")}
              value={
                spots ? (
                  <>
                    {tr("players", { count: spots.total })}{" "}
                    <span className={spotsClass}>
                      (
                      {isFull
                        ? tTournaments("full")
                        : tTournaments("spotsLeft", { count: spots.left })}
                      )
                    </span>
                  </>
                ) : (
                  tr("noLimit")
                )
              }
            />
          </dl>
        </Section>

        {t.schedule && t.schedule.length > 0 && (
          <Section title={tr("schedule")}>
            <ScheduleList items={t.schedule} timeZone={timeZone} />
          </Section>
        )}

        {/* Entry Fees */}
        <Section title={tr("entryFees")}>
          <table className="table w-full">
            <thead>
              <tr>
                <th className="text-left">{tr("category")}</th>
                <th className="text-right">{tr("fee")}</th>
              </tr>
            </thead>
            <tbody>
              {feeRows.map(({ fee, amount_cents }) => (
                <tr key={fee.id}>
                  <td>
                    {describe.label(fee.tier)}
                    {[
                      ...describe.conditions(fee),
                      ...describe.periodNotes(fee, nowDate),
                    ].map((note) => (
                      <span
                        key={note}
                        className="text-text-muted block text-xs"
                      >
                        {note}
                      </span>
                    ))}
                  </td>
                  <td className="font-cinzel text-text-primary text-right font-semibold">
                    {money(amount_cents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {t.age_cutoff &&
            t.entry_fees.some((fee) => fee.tier === "age_based") && (
              <p className="font-lato text-text-muted mt-2 text-xs">
                {tr("agesCountedOn", {
                  date: formatCalendarDate(
                    ageCountingOf(t).date,
                    undefined,
                    locale,
                  ),
                })}
              </p>
            )}
        </Section>

        {/* Prizes */}
        {(prizeCategories.length > 0 || specialPrizes.length > 0) && (
          <Section title={tr("prizes")}>
            <ul className="flex flex-col gap-3">
              {prizeCategories.map((cat) => (
                <li key={cat.id}>
                  <p className="font-cinzel text-gold-muted mb-2 text-xs font-semibold tracking-widest uppercase">
                    {cat.name}
                  </p>
                  <ul className="flex flex-col gap-1">
                    {cat.prizes.map((prize) => (
                      <li
                        key={prize.id}
                        className="font-lato text-text-body flex justify-between gap-3 text-sm"
                      >
                        <span>
                          {prize.placement === null
                            ? cat.name
                            : placementLabel(prize.placement, locale)}
                        </span>
                        <span className="font-cinzel text-text-primary text-right font-semibold">
                          {prizeValue(prize)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
              {/* A special prize is a category with one prize and no
                  placement; the eligibility rule lives in the name ("Best
                  Female Player"). They read as a category of their own. */}
              {specialPrizes.length > 0 && (
                <li>
                  <p className="font-cinzel text-gold-muted mb-2 text-xs font-semibold tracking-widest uppercase">
                    {tr("special")}
                  </p>
                  <ul className="flex flex-col gap-1">
                    {specialPrizes.map((sp) => (
                      <li
                        key={sp.id}
                        className="font-lato text-text-body flex justify-between gap-3 text-sm"
                      >
                        <span>{sp.name}</span>
                        <span className="font-cinzel text-text-primary text-right font-semibold">
                          {prizeValue(sp.prizes[0])}
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              )}
              {(t.prizes ?? []).some((category) => category.is_oku) && (
                <li>
                  <OkuPrizeNote prizes={t.prizes} />
                </li>
              )}
            </ul>
          </Section>
        )}

        {/* Restrictions */}
        {t.restrictions && (
          <Section title={tr("restrictions")}>
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {t.restrictions.max_rating != null && (
                <InfoRow
                  label={tr("rating")}
                  value={tr("upTo", { max: t.restrictions.max_rating })}
                />
              )}
              {(t.restrictions.min_age != null ||
                t.restrictions.max_age != null) && (
                <InfoRow
                  label={tr("age")}
                  value={
                    t.restrictions.min_age != null &&
                    t.restrictions.max_age != null
                      ? tr("years", {
                          min: t.restrictions.min_age,
                          max: t.restrictions.max_age - 1,
                        })
                      : t.restrictions.min_age != null
                        ? tr("yearsMin", { min: t.restrictions.min_age })
                        : tr("yearsMax", { max: t.restrictions.max_age ?? 0 })
                  }
                />
              )}
              {born && <InfoRow label={tr("born")} value={born} />}
              {t.restrictions.gender && (
                <InfoRow
                  label={tr("gender")}
                  value={genderLabel(t.restrictions.gender)}
                />
              )}
              {t.restrictions.nationality && (
                <InfoRow
                  label={tr("nationality")}
                  value={
                    countryName(t.restrictions.nationality, locale)
                  }
                />
              )}
              {(t.restrictions.titles?.length ?? 0) > 0 && (
                <InfoRow
                  label={tr("titles")}
                  value={t.restrictions.titles!.join(", ")}
                />
              )}
            </dl>
          </Section>
        )}

        {/* Description */}
        {t.description && (
          <Section title={tr("description")}>
            <p className="font-lato text-text-body text-sm leading-relaxed">
              {t.description}
            </p>
          </Section>
        )}

        {/* Organizer */}
        {t.organization && (
          <Section title={t.organization.name}>
            <div className="flex flex-col gap-1">
              {t.organization.description && (
                <p className="font-lato text-text-body text-sm leading-relaxed">
                  {t.organization.description}
                </p>
              )}
              <div className="font-lato text-text-secondary flex flex-col gap-1 text-sm">
                <a
                  href={`mailto:${t.organization.email}`}
                  className="hover:text-gold-bright transition-colors"
                >
                  <span aria-hidden="true">✉</span> {t.organization.email}
                </a>
                {t.organization.phone && (
                  <a
                    href={`tel:${t.organization.phone}`}
                    className="hover:text-gold-bright transition-colors"
                  >
                    <span aria-hidden="true">☎</span> {t.organization.phone}
                  </a>
                )}
                {orgLinks.map((link, i) => (
                  <a
                    key={i}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-gold-bright transition-colors"
                  >
                    <span aria-hidden="true">↗</span> {link.label}
                    <span className="sr-only"> {tCommon("opensInNewTab")}</span>
                  </a>
                ))}
              </div>
            </div>
          </Section>
        )}
      </div>

      {/* ── Right: sticky register card ── */}
      <aside className="md:sticky md:top-24">
        <div className="card card--featured flex flex-col gap-4 p-6">
          <h2 className="font-cinzel text-text-primary text-lg font-semibold tracking-wider">
            {tr("registerHeading")}
          </h2>

          {/* Price */}
          <div>
            <div className="font-cinzel text-text-primary text-3xl font-bold">
              {money(startingFee.amount_cents)}
            </div>
            {startingFee.row &&
              describe
                .periodNotes(startingFee.row.fee, nowDate)
                .map((note) => (
                  <p
                    key={note}
                    className="font-lato text-text-muted text-sm"
                  >
                    {note}
                  </p>
                ))}
            {startingFee.cheaperRestricted && (
              <p className="font-lato text-text-muted mt-1 text-xs">
                {startingFee.cheaperRestricted.amount_cents === 0
                  ? tr("freeEntry")
                  : tr("fromForEligible", {
                      amount: money(startingFee.cheaperRestricted.amount_cents),
                    })}
              </p>
            )}
          </div>

          {/* CTA */}
          {(registrationStatus === "confirmed" ||
            registrationStatus === "withdrawn") &&
          dependentToRegisterId &&
          !isRegistrationClosed &&
          !t.registration_paused &&
          !isFull ? (
            <div className="flex flex-col gap-2">
              <p className="font-lato text-text-secondary text-sm">
                {registrationStatus === "withdrawn"
                  ? tr("entryRefunded")
                  : tr("youreRegistered")}
              </p>
              <Link
                href={`/tournaments/${t.slug}/register?participant=${encodeURIComponent(dependentToRegisterId)}`}
                className="btn-primary block w-full rounded-md text-center"
              >
                {tr("registerDependent")}
              </Link>
            </div>
          ) : registrationStatus === "confirmed" ? (
            <button
              className="btn-primary w-full rounded-md opacity-50"
              disabled
            >
              {tr("registered")}
            </button>
          ) : isRegistrationClosed ? (
            <button
              className="btn-primary w-full rounded-md opacity-50"
              disabled
            >
              {tr("closed")}
            </button>
          ) : registrationStatus === "pending_payment" ? (
            <Link
              href={`/tournaments/${t.slug}/register`}
              className="btn-primary block w-full rounded-md text-center"
            >
              {tr("completePayment")}
            </Link>
          ) : t.registration_paused ? (
            <button
              className="btn-primary w-full rounded-md opacity-50"
              disabled
            >
              {tr("paused")}
            </button>
          ) : isFull ? (
            <button
              className="btn-primary w-full rounded-md opacity-50"
              disabled
            >
              {tr("fullCapacity")}
            </button>
          ) : registrationStatus === "withdrawn" ? (
            <div className="flex flex-col gap-2">
              <p className="font-lato text-text-secondary text-sm">
                {tr("entryRefunded")}
              </p>
              <button
                className="btn-primary w-full rounded-md opacity-50"
                disabled
              >
                {tr("registerNow")}
              </button>
            </div>
          ) : !isAuthenticated ? (
            <Link
              href={`/auth/login?redirectTo=${encodeURIComponent(`/tournaments/${t.slug}/register`)}&message=login-required`}
              className="btn-primary block w-full rounded-md text-center"
            >
              {tr("signInToRegister")}
            </Link>
          ) : (
            <Link
              href={`/tournaments/${t.slug}/register`}
              className="btn-primary block w-full rounded-md text-center"
            >
              {tr("registerNow")}
            </Link>
          )}

          {/* Spots */}
          <div className="font-lato text-text-secondary text-sm">
            {spots && (
              <p>
                {tr.rich("spotsRemaining", {
                  left: spots.left,
                  total: spots.total,
                  count: (chunks) => (
                    <span className={`font-semibold ${spotsClass}`}>
                      {chunks}
                    </span>
                  ),
                })}
              </p>
            )}
            {/* Deadline */}
            <p className="font-lato text-text-muted text-sm">
              <span aria-hidden="true">⏰ </span>
              {closedEarly
                ? tr("closedEarly")
                : tr(isRegistrationClosed ? "closedOn" : "closesOn", {
                    date: instant(t.registration_deadline),
                  })}
            </p>
          </div>
        </div>
      </aside>
    </div>
  );

  const startingRankContent = (
    <StartingRankTab
      startingRank={startingRank}
      canViewStartingRank={canViewStartingRank}
      tournamentStarted={tournamentStarted}
      isAuthenticated={isAuthenticated}
      isNationalRated={t.is_national_rated}
    />
  );

  return (
    <div className="bg-bg-base">
      <main className="mx-auto max-w-300 px-6 py-8 md:px-10">
        {/* Header — always visible above tabs */}
        <div className="mb-6">
          <h1 className="font-cinzel text-text-primary text-2xl leading-tight font-semibold tracking-wider">
            {t.name}
          </h1>
          {t.organization && (
            <p className="font-lato text-text-secondary text-sm">
              {tr.rich("organizedBy", {
                org: t.organization.name,
                name: (chunks) => (
                  <span className="text-gold-bright">{chunks}</span>
                ),
              })}
            </p>
          )}

          {/* Badges */}
          <div className="mt-2 flex flex-wrap gap-2">
            <span className="badge-format">{formatLabel(t.format?.type)}</span>
            {t.is_fide_rated && (
              <span className="badge-fide">{tChess("fideRated")}</span>
            )}
            {t.is_national_rated && (
              <span className="badge-national">{tChess("nationalRated")}</span>
            )}
            {!t.is_fide_rated && !t.is_national_rated && (
              <span className="badge-unrated">{tChess("unrated")}</span>
            )}
            {!t.restrictions && (
              <span className="badge-open">{tChess("openToAll")}</span>
            )}
          </div>
        </div>

        {/* Tabbed content */}
        <TournamentTabs
          tournamentDetailsContent={detailsContent}
          startingRankContent={startingRankContent}
          winnersContent={
            winners.length > 0 ? <WinnersTab winners={winners} /> : undefined
          }
        />
      </main>
    </div>
  );
}
