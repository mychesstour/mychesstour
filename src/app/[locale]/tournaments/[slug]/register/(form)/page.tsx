import { Link } from "@/i18n/navigation";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { currentLocale, localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAppPlayerId, getAuthClaims } from "@/services/supabase/permission";
import { normalizeRestrictions } from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import { GET as getTournament } from "@/app/api/v1/tournaments/[slug]/route";
import { callRoute } from "@/lib/http/call-route";
import type { TournamentDetail } from "../../types";
import type { PlayerProfile } from "../types";
import type {
  CartPlayer,
  UnavailableReason,
} from "../_components/RegisterForm";
import RegisterForm from "../_components/RegisterForm";
import RegisterFormSkeleton from "../_components/RegisterFormSkeleton";
import PaymentInProgress from "../_components/PaymentInProgress";
import { loadRegisterParticipants } from "../_lib/participant";
import { loadCartState } from "../_lib/cart";
import { ratingColumnsOf } from "@/lib/fide/rating";
import { nationalColumnsFor } from "@/lib/national-ratings/ids";

export const dynamic = "force-dynamic";

const PROFILE_COLUMNS =
  "id, first_name, last_name, gender, oku_verified, ...player_details(date_of_birth, id_last4), fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified, current:current_national_rating(rating)), nationality, fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title)";

async function fetchTournament(slug: string): Promise<TournamentDetail | null> {
  try {
    const res = await callRoute(getTournament, `/api/v1/tournaments/${slug}`, {
      slug,
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const tournament = await fetchTournament(slug);
  if (!tournament) {
    const t = await getTranslations("TournamentDetail");
    return { title: t("notFound") };
  }
  const t = await getTranslations("Register");
  return {
    title: { absolute: t("metaTitle", { name: tournament.name }) },
  };
}

function unavailableReason(
  status: string | undefined,
): UnavailableReason | null {
  if (status === "confirmed") return "confirmed";
  if (status === "withdrawn") return "withdrawn";
  return null;
}

async function RegistrationPaused({ slug }: { slug: string }) {
  const t = await getTranslations("Register");
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">{t("paused")}</h1>
        <p className="confirm-body">{t("pausedBody")}</p>
        <Link
          href={`/tournaments/${slug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          {t("backToTournament")}
        </Link>
      </div>
    </div>
  );
}

async function NothingToRegister({
  slug,
  onlySelf,
}: {
  slug: string;
  onlySelf: boolean;
}) {
  const t = await getTranslations("Register");
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">
          {onlySelf ? t("alreadyRegistered") : t("noOneLeft")}
        </h1>
        <p className="confirm-body">
          {onlySelf ? t("confirmedPlace") : t("everyoneRegistered")}
        </p>
        <Link
          href={`/tournaments/${slug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          {t("backToTournament")}
        </Link>
      </div>
    </div>
  );
}

async function RegisterPageContent({
  slug,
  requested,
}: {
  slug: string;
  requested: string[];
}) {
  const tournament = await fetchTournament(slug);
  if (!tournament) notFound();

  const tournamentId = tournament.id;

  const claims = await getAuthClaims();

  if (!claims) {
    redirect(
      await localePath(
        `/auth/login?redirectTo=${encodeURIComponent(`/tournaments/${slug}/register`)}&message=login-required`,
      ),
    );
  }

  const selfPlayerId = await getAppPlayerId();
  if (!selfPlayerId) notFound();

  const t = await getTranslations("Register");
  const choice = await loadRegisterParticipants(
    claims.id,
    undefined,
    undefined,
    await currentLocale(),
  );
  if (!choice.ok) {
    console.error(
      "Register page: failed to load the caller's dependents",
      choice.error,
    );
  }
  const options = choice.ok
    ? choice.options
    : [{ id: selfPlayerId, name: t("myself"), isSelf: true, disabled: false }];
  const participantById = new Map(
    (choice.ok ? choice.participants : []).map((p) => [p.id, p]),
  );
  const ids = options.map((o) => o.id);

  const supabase = await createClient();
  const [{ data: profileRows }, cart] = await Promise.all([
    supabase.from("players").select(PROFILE_COLUMNS).in("id", ids),
    loadCartState(tournamentId, ids),
  ]);

  const ownLive = cart.live.find(
    (a) => a.payerUserId === claims.id && a.checkoutUrl,
  );
  if (ownLive) {
    const nameById = new Map(options.map((o) => [o.id, o.name]));
    return (
      <PaymentInProgress
        tournamentSlug={slug}
        lines={ownLive.lines.map((line) => ({
          name:
            line.participantId === selfPlayerId
              ? t("you")
              : (nameById.get(line.participantId) ?? line.name),
          feeTier: line.feeTier,
          grossCents: line.grossCents,
        }))}
        totalCents={ownLive.totalCents}
        checkoutUrl={ownLive.checkoutUrl!}
        unlockAt={ownLive.unlockAt}
      />
    );
  }

  const profileById = new Map(
    (profileRows ?? []).map(
      ({
        id,
        first_name,
        last_name,
        fide_rating_verified,
        fide,
        fide_player,
        national_rating_ids,
        ...profile
      }): [string, PlayerProfile] => [
        id,
        {
          ...profile,
          ...ratingColumnsOf({
            first_name,
            last_name,
            fide_rating_verified,
            fide,
            fide_player,
          }),
          ...nationalColumnsFor(national_rating_ids, tournament.venue.country),
        },
      ],
    ),
  );
  const paidForElsewhere = new Set(
    cart.live
      .filter((a) => a.payerUserId !== claims.id)
      .flatMap((a) => a.participantIds),
  );

  const players: CartPlayer[] = options.map((option) => {
    const known = participantById.get(option.id);
    const unavailable: UnavailableReason | null = option.disabled
      ? "agedOut"
      : paidForElsewhere.has(option.id)
        ? "paidElsewhere"
        : unavailableReason(cart.statusByPlayer.get(option.id));
    return {
      id: option.id,
      firstName: option.isSelf ? t("you") : (known?.firstName ?? option.name),
      name: option.isSelf ? t("myself") : option.name,
      isSelf: option.isSelf,
      profile: profileById.get(option.id) ?? null,
      unavailable,
    };
  });

  if (players.every((p) => p.unavailable)) {
    return <NothingToRegister slug={slug} onlySelf={players.length === 1} />;
  }

  if (tournament.registration_paused) {
    return <RegistrationPaused slug={slug} />;
  }

  return (
    <Suspense fallback={<RegisterFormSkeleton />}>
      <RegisterForm
        tournament={tournament}
        userId={selfPlayerId}
        players={players}
        initialSelected={requested}
        restrictions={normalizeRestrictions(tournament.restrictions)}
      />
    </Suspense>
  );
}

export default async function RegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ participant?: string | string[] }>;
}) {
  const { slug } = await params;
  const { participant } = await searchParams;
  const requested =
    typeof participant === "string" ? [participant] : (participant ?? []);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-2xl px-6 py-10 md:px-10">
        <RegisterPageContent slug={slug} requested={requested} />
      </main>
    </div>
  );
}
