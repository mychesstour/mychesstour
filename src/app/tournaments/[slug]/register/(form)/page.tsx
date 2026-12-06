import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { computeEntryFeeBreakdown } from "@/services/payments/fees";
import { normalizeRestrictions } from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import { GET as getTournament } from "@/app/api/v1/tournaments/[slug]/route";
import { callRoute } from "@/lib/http/call-route";
import type { TournamentDetail } from "../../types";
import type { PlayerProfile } from "../types";
import type {
  CartPlayer,
  FeeBreakdownByTier,
} from "../_components/RegisterForm";
import RegisterForm from "../_components/RegisterForm";
import RegisterFormSkeleton from "../_components/RegisterFormSkeleton";
import PaymentInProgress from "../_components/PaymentInProgress";
import { loadRegisterParticipants } from "../_lib/participant";
import { loadCartState } from "../_lib/cart";

export const dynamic = "force-dynamic";

const PROFILE_COLUMNS =
  "user_id, gender, oku_status, date_of_birth, title, fide_rating, national_rating, fide_id, mcf_id, nationality";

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
  if (!tournament) return { title: "Tournament Not Found" };
  return {
    title: `Register – ${tournament.name} | MY Chess Tour`,
  };
}

function unavailableReason(status: string | undefined): string | null {
  if (status === "confirmed") return "already registered";
  if (status === "forfeited") return "can't re-register";
  return null;
}

function NothingToRegister({
  slug,
  onlySelf,
}: {
  slug: string;
  onlySelf: boolean;
}) {
  return (
    <div className="mx-auto max-w-lg">
      <div className="card card--featured flex flex-col p-8 text-center">
        <h1 className="confirm-title">
          {onlySelf ? "You're already registered" : "No one left to register"}
        </h1>
        <p className="confirm-body">
          {onlySelf
            ? "You have a confirmed place in this tournament."
            : "Everyone you can register for this tournament is already registered or has a payment in progress."}
        </p>
        <Link
          href={`/tournaments/${slug}`}
          className="btn-secondary mt-2 rounded-md text-center"
        >
          Back to Tournament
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
      `/auth/login?redirectTo=${encodeURIComponent(`/tournaments/${slug}/register`)}&message=login-required`,
    );
  }

  const choice = await loadRegisterParticipants(claims.id, undefined);
  if (!choice.ok) {
    console.error(
      "Register page: failed to load the caller's dependents",
      choice.error,
    );
  }
  const options = choice.ok
    ? choice.options
    : [{ id: claims.id, name: "Myself", isSelf: true, disabled: false }];
  const participantById = new Map(
    (choice.ok ? choice.participants : []).map((p) => [p.id, p]),
  );
  const ids = options.map((o) => o.id);

  const supabase = await createClient();
  const [{ data: profileRows }, { data: commission }, cart] = await Promise.all(
    [
      supabase
        .from("player_profiles")
        .select(PROFILE_COLUMNS)
        .in("user_id", ids),
      supabaseAdmin
        .from("tournaments")
        .select("commission_rate, organizer_commission_pct")
        .eq("id", tournamentId)
        .single(),
      loadCartState(tournamentId, ids),
    ],
  );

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
            line.participantId === claims.id
              ? "You"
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

  const commissionRate = commission?.commission_rate ?? 10;
  const organizerCommissionPct = commission?.organizer_commission_pct ?? 0;
  const breakdownFor = (entryCents: number) =>
    computeEntryFeeBreakdown(
      entryCents,
      commissionRate,
      organizerCommissionPct,
    );
  const feeBreakdown: FeeBreakdownByTier = {
    standard: breakdownFor(tournament.entry_fees.standard.amount_cents),
  };
  for (const tier of tournament.entry_fees.additional ?? []) {
    feeBreakdown[tier.type] = breakdownFor(tier.amount_cents);
  }

  const profileById = new Map(
    ((profileRows ?? []) as (PlayerProfile & { user_id: string })[]).map(
      ({ user_id, ...profile }) => [user_id, profile as PlayerProfile],
    ),
  );
  const paidForElsewhere = new Set(
    cart.live
      .filter((a) => a.payerUserId !== claims.id)
      .flatMap((a) => a.participantIds),
  );

  const players: CartPlayer[] = options.map((option) => {
    const known = participantById.get(option.id);
    const unavailable = option.disabled
      ? "turned 18, registers themselves"
      : paidForElsewhere.has(option.id)
        ? "someone else is paying for them"
        : unavailableReason(cart.statusByPlayer.get(option.id));
    return {
      id: option.id,
      firstName: option.isSelf ? "You" : (known?.firstName ?? option.name),
      name: option.isSelf ? "Myself" : option.name,
      isSelf: option.isSelf,
      profile: profileById.get(option.id) ?? null,
      unavailable,
    };
  });

  if (players.every((p) => p.unavailable)) {
    return <NothingToRegister slug={slug} onlySelf={players.length === 1} />;
  }

  return (
    <Suspense fallback={<RegisterFormSkeleton />}>
      <RegisterForm
        tournament={tournament}
        userId={claims.id}
        players={players}
        initialSelected={requested}
        restrictions={normalizeRestrictions(tournament.restrictions)}
        feeBreakdown={feeBreakdown}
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
