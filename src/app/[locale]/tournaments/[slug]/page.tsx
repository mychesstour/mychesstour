import { Suspense } from "react";
import { unstable_cache } from "next/cache";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { currentLocale } from "@/i18n/server";
import NavBar from "@/components/NavBar";
import { isArchived } from "@/lib/tournaments/listing";
import TournamentDetail from "./_components/TournamentDetail";
import DetailSkeleton from "./_components/DetailSkeleton";
import type {
  TournamentDetail as TournamentDetailType,
  StartingRankPlayer,
} from "./types";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { GET as getTournament } from "@/app/api/v1/tournaments/[slug]/route";
import { callRoute } from "@/lib/http/call-route";
import { loadRegisterParticipants } from "./register/_lib/participant";
import { registrationStatus as computeRegistrationStatus } from "@/lib/tournaments/registration-status";
import {
  formatCalendarDate,
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { loadPublicWinners } from "@/services/prizes/public-winners";
import {
  ONE_DAY_SECONDS,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";

// Must be a literal — Next statically analyzes this export. Mirrors ONE_DAY_SECONDS (86400).
export const revalidate = 86400;

async function loadTournament(
  slug: string,
): Promise<TournamentDetailType | null> {
  const res = await callRoute(getTournament, `/api/v1/tournaments/${slug}`, {
    slug,
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`GET /api/v1/tournaments/${slug} returned ${res.status}`);
  }
  const json = await res.json();
  return json.data ?? null;
}

async function fetchTournament(
  slug: string,
): Promise<TournamentDetailType | null> {
  try {
    return await unstable_cache(loadTournament, ["tournament-detail"], {
      revalidate: ONE_DAY_SECONDS,
      tags: [TOURNAMENTS_LIST_TAG, tournamentTag(slug)],
    })(slug);
  } catch {
    return null;
  }
}

async function fetchStartingRank(
  tournamentId: string,
  formatType: string,
): Promise<StartingRankPlayer[]> {
  const { data: registrations, error: regError } = await supabaseAdmin
    .from("registrations")
    .select("user_id")
    .eq("tournament_id", tournamentId)
    .eq("status", "confirmed");

  if (regError || !registrations || registrations.length === 0) {
    return [];
  }

  const userIds = (registrations as Array<{ user_id: string | null }>)
    .map((r) => r.user_id)
    .filter((id): id is string => id != null);

  if (userIds.length === 0) return [];

  const [{ data: users }, { data: profiles }] = await Promise.all([
    supabaseAdmin
      .from("users")
      .select("id, first_name, last_name")
      .in("id", userIds),
    supabaseAdmin
      .from("player_profiles")
      .select(
        "user_id, title, fide_id, fide_rating, national_rating, nationality, mcf_id, gender",
      )
      .in("user_id", userIds),
  ]);

  const userMap = new Map(
    (
      (users as Array<{ id: string; first_name: string; last_name: string }>) ??
      []
    ).map((u) => [u.id, u]),
  );
  const profileMap = new Map(
    (
      (profiles as Array<{
        user_id: string;
        title: string | null;
        fide_id: number | null;
        fide_rating: Record<string, number> | null;
        national_rating: number | null;
        nationality: string | null;
        mcf_id: number | null;
        gender: "male" | "female" | null;
      }>) ?? []
    ).map((p) => [p.user_id, p]),
  );

  const players = userIds
    .map((userId) => {
      const user = userMap.get(userId);
      if (!user) return null;

      const profile = profileMap.get(userId);
      const fideRatingObj = profile?.fide_rating ?? null;

      let fide_rating: number | null = null;
      if (fideRatingObj) {
        if (formatType === "blitz") {
          fide_rating =
            fideRatingObj.blitz ??
            fideRatingObj.rapid ??
            fideRatingObj.standard ??
            null;
        } else if (formatType === "rapid") {
          fide_rating = fideRatingObj.rapid ?? fideRatingObj.standard ?? null;
        } else {
          fide_rating = fideRatingObj.standard ?? null;
        }
      }

      return {
        user_id: userId,
        name: `${user.first_name} ${user.last_name}`,
        title: profile?.title ?? null,
        fide_id: profile?.fide_id ?? null,
        fide_rating,
        national_rating: profile?.national_rating ?? null,
        nationality: profile?.nationality ?? null,
        mcf_id: profile?.mcf_id ?? null,
        gender: profile?.gender ?? null,
      };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  players.sort((a, b) => {
    const hasFideA = a.fide_rating != null;
    const hasFideB = b.fide_rating != null;
    const hasMcfA = a.national_rating != null;
    const hasMcfB = b.national_rating != null;

    if (hasFideA && hasFideB) return b.fide_rating! - a.fide_rating!;
    if (hasFideA) return -1;
    if (hasFideB) return 1;
    if (hasMcfA && hasMcfB) return b.national_rating! - a.national_rating!;
    if (hasMcfA) return -1;
    if (hasMcfB) return 1;
    return a.name.localeCompare(b.name);
  });

  return players.map((p, i) => ({ ...p, rank: i + 1 }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const tournament = await fetchTournament(slug);

  const t = await getTranslations("TournamentDetail");
  const tChess = await getTranslations("Chess");
  const locale = await currentLocale();

  if (!tournament) {
    return {
      title: t("notFound"),
    };
  }

  // Calendar dates, formatted from their own parts: new Date("2026-08-10") is
  // UTC midnight, which renders as the 9th wherever the build runs west of
  // Greenwich — and this string is what search engines and link previews cache.
  const LONG_DATE: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "long",
    year: "numeric",
  };
  const startDate = formatCalendarDate(
    tournament.start_date,
    LONG_DATE,
    locale,
  );
  const endDate = formatCalendarDate(tournament.end_date, LONG_DATE, locale);
  const formatType = tournament.format.type?.toLowerCase();
  const format =
    formatType === "rapid" ||
    formatType === "blitz" ||
    formatType === "classical"
      ? tChess(`format.${formatType}`).toLowerCase()
      : tournament.format.type;

  const description =
    tournament.description?.trim() ||
    `${t("metaDescription", {
      name: tournament.name,
      format,
      venue: tournament.venue.name,
      state: tournament.venue.state,
      start: startDate,
      end: endDate,
    })}${tournament.is_fide_rated ? t("metaFide") : ""}${tournament.is_mcf_rated ? t("metaMcf") : ""}`;

  const ogTitle = `${tournament.name} | MY Chess Tour`;

  return {
    title: tournament.name,
    description,
    ...(isArchived(tournament) ? { robots: { index: false } } : {}),
    openGraph: {
      title: ogTitle,
      description,
      type: "article",
      siteName: "MY Chess Tour",
    },
    twitter: {
      card: "summary",
      title: ogTitle,
      description,
    },
  };
}

async function findDependentToRegister(
  userId: string,
  tournamentId: string,
): Promise<string | null> {
  const choice = await loadRegisterParticipants(userId, undefined);
  if (!choice.ok) {
    console.error(
      `Tournament ${tournamentId}: failed to load the caller's dependents`,
      choice.error,
    );
    return null;
  }
  const dependentIds = choice.participants
    .filter((p) => !p.isSelf)
    .map((p) => p.id);
  if (dependentIds.length === 0) return null;

  const { data, error } = await supabaseAdmin
    .from("registrations")
    .select("user_id")
    .eq("tournament_id", tournamentId)
    .eq("status", "confirmed")
    .in("user_id", dependentIds);
  if (error) {
    console.error(
      `Tournament ${tournamentId}: failed to check dependents' registrations`,
      error.message,
    );
    return null;
  }
  const registered = new Set(
    (data as Array<{ user_id: string }>).map((r) => r.user_id),
  );
  return dependentIds.find((id) => !registered.has(id)) ?? null;
}

export async function TournamentDetailData({ slug }: { slug: string }) {
  const tournament = await fetchTournament(slug);

  if (!tournament) {
    return notFound();
  }

  // The slug resolved to a tournament; use its UUID for all internal queries.
  const tournamentId = tournament.id;

  const claims = await getAuthClaims();

  let registrationStatus: string | null = null;
  if (claims) {
    const { data: registration } = await supabaseAdmin
      .from("registrations")
      .select("status")
      .eq("user_id", claims.id)
      .eq("tournament_id", tournamentId)
      .maybeSingle();
    registrationStatus = registration?.status ?? null;
  }
  const isConfirmed = registrationStatus === "confirmed";
  const dependentToRegisterId =
    claims && isConfirmed
      ? await findDependentToRegister(claims.id, tournamentId)
      : null;

  // A platform-distributed prize pool must be fully funded before anyone can
  // register (#523). Read live, outside the tournament cache: it changes when a
  // sponsor's payment clears, not when the tournament is edited.
  let awaitingPrizeFunding = false;
  if (tournament.prizes?.distribution === "platform") {
    const { data: blocked, error: poolError } = await supabaseAdmin.rpc(
      "prize_pool_blocks_registration",
      { p_tournament_id: tournamentId },
    );
    if (poolError) {
      // Fail closed, as checkout does: the button says why it's unavailable.
      console.error(
        `Tournament ${tournamentId}: failed to check the prize pool`,
        poolError.message,
      );
    }
    awaitingPrizeFunding = poolError ? true : blocked === true;
  }

  const now = new Date();
  // registration_closed_at is the effective close time (the deadline by default,
  // earlier if the organizer closed registration early). Registration always
  // closes on or before the tournament starts, so this also covers the
  // "tournament has started" case.
  const { isClosed: registrationClosed } = computeRegistrationStatus(
    tournament.registration_closed_at,
    tournament.registration_deadline,
    now,
  );
  const isAtCapacity =
    tournament.max_participants > 0 &&
    tournament.current_participants >= tournament.max_participants;
  const canViewStartingRank = registrationClosed || isAtCapacity || isConfirmed;

  const startingRank = canViewStartingRank
    ? await fetchStartingRank(tournamentId, tournament.format.type)
    : null;

  const finished =
    tournament.end_date <=
    getTodayInTimeZone(resolveTimeZone(tournament.timezone));
  const winners = finished
    ? await loadPublicWinners(tournamentId, {
        categories: tournament.prizes?.categories,
        special: tournament.prizes?.special ?? undefined,
        distribution: tournament.prizes?.distribution,
      })
    : [];

  return (
    <TournamentDetail
      tournament={tournament}
      isAuthenticated={!!claims}
      registrationStatus={registrationStatus}
      dependentToRegisterId={dependentToRegisterId}
      awaitingPrizeFunding={awaitingPrizeFunding}
      canViewStartingRank={canViewStartingRank}
      startingRank={startingRank}
      winners={winners}
      now={now.toISOString()}
    />
  );
}

export default async function TournamentDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <Suspense fallback={<DetailSkeleton />}>
        <TournamentDetailData slug={slug} />
      </Suspense>
    </div>
  );
}
