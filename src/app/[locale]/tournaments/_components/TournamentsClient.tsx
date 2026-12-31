"use client";

import { useState, useMemo } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { SUPPORTED_COUNTRIES } from "@/lib/tournaments/venues";
import type { Tournament } from "../types";
import { getTournamentDateState } from "../utils";
import {
  addCalendarDays,
  endOfMonth,
  getTodayInTimeZone,
  resolveTimeZone,
  startOfMonth,
} from "@/lib/tournaments/datetime";
import { isPubliclyListed } from "@/lib/tournaments/listing";
import FilterBar from "./FilterBar";
import TournamentSection from "./TournamentSection";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Every supported country's regions, flattened — discovery filters across all
// venues, not one country at a time.
const ALL_REGIONS = SUPPORTED_COUNTRIES.flatMap((c) =>
  c.regions.map((r) => r.name),
);

interface Props {
  tournaments: Tournament[];
  now: string; // ISO instant from the server — keeps SSR and hydration in sync
}

export default function TournamentsClient({ tournaments, now }: Props) {
  const t = useTranslations("Tournaments");
  const [search, setSearch] = useState("");
  const [formats, setFormats] = useState<string[]>([]);
  const [states, setStates] = useState<string[]>([]);
  const [ratings, setRatings] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState("any");

  // A tournament's dates are calendar dates at its venue, so every date
  // question — is it on this week, is it over — is asked against the day it is
  // at that venue right now. Two tournaments can therefore answer differently
  // at the same instant. Resolved once per distinct zone rather than per
  // tournament: Intl formatting isn't free and most of the list shares a
  // handful of zones.
  const todayByZone = useMemo(() => {
    const instant = new Date(now);
    const zones = new Set(tournaments.map((t) => resolveTimeZone(t.timezone)));
    return new Map(
      [...zones].map((zone) => [zone, getTodayInTimeZone(zone, instant)]),
    );
  }, [now, tournaments]);

  const filtered = useMemo(() => {
    return tournaments.filter((tournament) => {
      const today = todayByZone.get(resolveTimeZone(tournament.timezone)) ?? "";
      // Search
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!tournament.name.toLowerCase().includes(q)) {
          return false;
        }
      }

      // Format
      if (
        formats.length > 0 &&
        !formats.includes(tournament.format?.type?.toLowerCase() ?? "")
      ) {
        return false;
      }

      // State
      if (states.length > 0 && !states.includes(tournament.venue.state)) {
        return false;
      }

      // Rating
      if (ratings.length > 0) {
        const matchFide = ratings.includes("fide") && tournament.is_fide_rated;
        const matchNational =
          ratings.includes("national") && tournament.is_national_rated;
        const matchUnrated =
          ratings.includes("unrated") &&
          !tournament.is_fide_rated &&
          !tournament.is_national_rated;
        if (!matchFide && !matchNational && !matchUnrated) return false;
      }

      // Date — "YYYY-MM-DD" strings compare chronologically as strings, so the
      // windows are built from the venue's today without ever constructing a
      // Date (which would re-introduce a runtime-timezone day shift).
      const { start_date: start, end_date: end } = tournament;
      if (dateFilter === "this-week") {
        if (start > addCalendarDays(today, 7) || end < today) return false;
      } else if (dateFilter === "this-month") {
        if (start > endOfMonth(today) || end < startOfMonth(today))
          return false;
      } else if (dateFilter === "next-month") {
        if (start > endOfMonth(today, 1) || end < startOfMonth(today, 1))
          return false;
      }

      return true;
    });
  }, [tournaments, search, formats, states, ratings, dateFilter, todayByZone]);

  const { ongoing, upcoming, past } = useMemo(() => {
    const ongoing: Tournament[] = [];
    const upcoming: Tournament[] = [];
    const past: Tournament[] = [];

    for (const t of filtered) {
      // Defensive: malformed dates would otherwise be silently dropped.
      if (!DATE_RE.test(t.start_date) || !DATE_RE.test(t.end_date)) {
        console.warn(
          `Tournament ${t.id} has an invalid start/end date; excluded from listing`,
        );
        continue;
      }

      const today = todayByZone.get(resolveTimeZone(t.timezone)) ?? "";
      const state = getTournamentDateState(t.start_date, t.end_date, today);

      if (state === "ongoing") {
        ongoing.push(t);
      } else if (state === "upcoming") {
        upcoming.push(t);
      } else if (isPubliclyListed(t.end_date, today)) {
        past.push(t);
      }
    }

    return { ongoing, upcoming, past };
  }, [filtered, todayByZone]);

  const totalVisible = ongoing.length + upcoming.length + past.length;
  const filterKey = JSON.stringify([
    search.trim().toLowerCase(),
    formats,
    states,
    ratings,
    dateFilter,
  ]);

  return (
    <>
      {/* Filter bar */}
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        formats={formats}
        onFormatsChange={setFormats}
        states={states}
        onStatesChange={setStates}
        ratings={ratings}
        onRatingsChange={setRatings}
        dateFilter={dateFilter}
        onDateFilterChange={setDateFilter}
        allStates={ALL_REGIONS}
      />

      {/* Tournament sections */}
      <div className="mx-auto max-w-300 px-10 py-6">
        {totalVisible === 0 ? (
          <div className="text-text-muted px-5 py-20 text-center">
            <div className="mb-4 text-4xl opacity-30">♟</div>
            <p className="text-sm leading-relaxed">
              {tournaments.length === 0 ? t("noneTitle") : t("noMatch")}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-8">
            {ongoing.length > 0 && (
              <TournamentSection
                key={`ongoing-${filterKey}`}
                label={t("ongoing")}
                tournaments={ongoing}
                now={now}
              />
            )}
            {upcoming.length > 0 && (
              <TournamentSection
                key={`upcoming-${filterKey}`}
                label={t("upcoming")}
                tournaments={upcoming}
                now={now}
              />
            )}
            {past.length > 0 && (
              <TournamentSection
                key={`past-${filterKey}`}
                label={t("past")}
                tournaments={past}
                now={now}
                dimmed
              />
            )}
          </div>
        )}
        <p className="mt-10 text-center">
          <Link
            href="/tournaments/archived"
            className="font-lato text-text-muted hover:text-gold-bright text-sm transition-colors"
          >
            {t("viewArchived")}
          </Link>
        </p>
      </div>
    </>
  );
}
