"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { TournamentDetail, Restrictions } from "../../types";
import { formatRm, formatRmExact, toTitleCase } from "@/app/tournaments/utils";
import type { EntryFeeBreakdown } from "@/services/payments/fees";
import type {
  CheckoutResponse,
  PlayerProfile,
  RegistrationRequest,
} from "../types";
import {
  buildTiers,
  checkHardEligibility,
  getMissingProfileFields,
  ratingContextOf,
  type TierOption,
} from "../_lib/tiers";
import type { PendingRegistration } from "./RegistrationPending";
import RegistrationPending from "./RegistrationPending";
import PlayerEntry from "./PlayerEntry";
import type { CompletableField } from "./CompleteProfilePrompt";

export type FeeBreakdownByTier = Record<string, EntryFeeBreakdown>;

export interface CartPlayer {
  id: string;
  firstName: string;
  name: string;
  isSelf: boolean;
  profile: PlayerProfile | null;
  unavailable: string | null;
}

interface FormParticipant {
  id: string;
  firstName: string;
  isSelf: boolean;
}

interface Props {
  tournament: TournamentDetail;
  userId: string;
  playerProfile?: PlayerProfile | null;
  participant?: FormParticipant | null;
  players?: CartPlayer[];
  initialSelected?: string[];
  restrictions?: Restrictions | null;
  feeBreakdown?: FeeBreakdownByTier;
}

type FormStatus = "idle" | "submitting" | "redirecting" | "success" | "error";

interface Entry {
  player: CartPlayer;
  tiers: TierOption[];
  tier: TierOption;
  breakdown: EntryFeeBreakdown;
  eligibilityError: string | null;
  missingFields: CompletableField[];
}

interface CheckoutErrorBody {
  error?: {
    message?: string;
    items?: { participant_id: string; message: string }[];
  };
}

function singlePlayer(
  userId: string,
  participant: FormParticipant | null,
  profile: PlayerProfile | null,
): CartPlayer {
  return {
    id: participant?.id ?? userId,
    firstName: participant?.firstName ?? "You",
    name: participant?.isSelf === false ? participant.firstName : "Myself",
    isSelf: participant ? participant.isSelf : true,
    profile,
    unavailable: null,
  };
}

function mergeProfile(
  prev: PlayerProfile | null,
  updated: Partial<PlayerProfile>,
): PlayerProfile {
  return {
    gender: updated.gender ?? prev?.gender ?? null,
    oku_status: prev?.oku_status ?? "none",
    date_of_birth: updated.date_of_birth ?? prev?.date_of_birth ?? null,
    title: prev?.title ?? null,
    fide_rating: prev?.fide_rating ?? null,
    national_rating: prev?.national_rating ?? null,
    fide_id: updated.fide_id ?? prev?.fide_id ?? null,
    mcf_id: updated.mcf_id ?? prev?.mcf_id ?? null,
    nationality: updated.nationality ?? prev?.nationality ?? null,
  };
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

export default function RegisterForm({
  tournament,
  userId,
  playerProfile = null,
  participant = null,
  players: givenPlayers,
  initialSelected,
  restrictions = null,
  feeBreakdown = {},
}: Props) {
  const [players] = useState<CartPlayer[]>(
    () => givenPlayers ?? [singlePlayer(userId, participant, playerProfile)],
  );
  const several = players.length > 1;

  const [profiles, setProfiles] = useState<
    Record<string, PlayerProfile | null>
  >(() => Object.fromEntries(players.map((p) => [p.id, p.profile])));
  const [selected, setSelected] = useState<string[]>(() => {
    const available = players.filter((p) => !p.unavailable).map((p) => p.id);
    const wanted = (initialSelected ?? []).filter((id) =>
      available.includes(id),
    );
    return wanted.length > 0 ? wanted : available.slice(0, 1);
  });
  const [now] = useState(() => new Date());
  const [initialTiers] = useState<Record<string, string | undefined>>(() =>
    Object.fromEntries(
      players.map((p) => [
        p.id,
        buildTiers(tournament, restrictions, p.profile, now)[0]?.type,
      ]),
    ),
  );
  const [tierBy, setTierBy] = useState<Record<string, string>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<FormStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingRegistration[] | null>(null);
  const focusAfterSave = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);

  const entries: Entry[] = useMemo(() => {
    const startDate = new Date(tournament.start_date);
    const rating = ratingContextOf(tournament);
    return players
      .filter((p) => selected.includes(p.id))
      .map((player) => {
        const profile = profiles[player.id] ?? null;
        const tiers = buildTiers(tournament, restrictions, profile, now);
        const wanted = tierBy[player.id] ?? initialTiers[player.id];
        const tier = tiers.find((t) => t.type === wanted) ?? tiers[0];
        const eligibilityError = tier.expired
          ? "This fee tier has expired."
          : checkHardEligibility(
              tier,
              restrictions,
              profile,
              startDate,
              rating,
            );
        return {
          player,
          tiers,
          tier,
          breakdown: feeBreakdown[tier.type] ?? {
            entry_cents: tier.amount_cents,
            processing_fee_cents: 0,
            gross_cents: tier.amount_cents,
          },
          eligibilityError,
          missingFields: eligibilityError
            ? []
            : getMissingProfileFields(tier, tournament, restrictions, profile),
        };
      });
  }, [
    players,
    selected,
    tierBy,
    initialTiers,
    profiles,
    tournament,
    restrictions,
    feeBreakdown,
    now,
  ]);

  const totalCents = entries.reduce(
    (sum, e) => sum + e.breakdown.gross_cents,
    0,
  );
  const processingCents = entries.reduce(
    (sum, e) => sum + e.breakdown.processing_fee_cents,
    0,
  );
  const anyIneligible = entries.some((e) => e.eligibilityError);
  const anyMissing = entries.some((e) => e.missingFields.length > 0);
  const busy = status === "submitting" || status === "redirecting";

  useEffect(() => {
    if (!focusAfterSave.current) return;
    focusAfterSave.current = false;
    if (submitRef.current && !submitRef.current.disabled) {
      submitRef.current.focus();
    } else {
      document.getElementById("register-fee-tier")?.focus();
    }
  }, [profiles]);

  useEffect(() => {
    if (status === "success") pendingRef.current?.focus();
  }, [status]);

  function toggle(id: string, on: boolean) {
    setSelected((prev) =>
      on
        ? players
            .filter((p) => prev.includes(p.id) || p.id === id)
            .map((p) => p.id)
        : prev.filter((x) => x !== id),
    );
    setServerErrors((prev) => without(prev, id));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || entries.length === 0 || anyIneligible || anyMissing) return;
    setStatus("submitting");
    setErrorMessage(null);
    setServerErrors({});

    try {
      const res = await fetch(
        `/api/v1/tournaments/${tournament.slug}/checkout`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: entries.map((entry) =>
              entry.player.id === userId
                ? { fee_tier: entry.tier.type }
                : {
                    fee_tier: entry.tier.type,
                    participant_id: entry.player.id,
                  },
            ),
          } satisfies RegistrationRequest),
        },
      );
      const json: Partial<CheckoutResponse> & CheckoutErrorBody =
        await res.json();
      const nextUrl = json.data?.checkout_url ?? json.data?.redirect_url;
      if (res.ok && nextUrl) {
        setStatus("redirecting");
        window.location.href = nextUrl;
        return;
      }
      const items = json.data?.items ?? [];
      if (res.ok && items.length > 0) {
        setPending(
          items.map((item, i) => {
            const entry =
              entries.find((en) => en.player.id === item.participant_id) ??
              entries[i];
            return {
              id: item.registration_id,
              fee_tier: entry?.tier.type ?? "standard",
              name:
                several && entry
                  ? entry.player.isSelf
                    ? entry.player.firstName
                    : entry.player.name
                  : null,
            };
          }),
        );
        setStatus("success");
        return;
      }
      setServerErrors(
        Object.fromEntries(
          (json.error?.items ?? []).map((item) => [
            item.participant_id,
            item.message,
          ]),
        ),
      );
      setErrorMessage(
        json.error?.message ?? "Registration failed. Please try again.",
      );
      setStatus("error");
    } catch {
      setErrorMessage("A network error occurred. Please try again.");
      setStatus("error");
    }
  }

  if (status === "success" && pending) {
    return (
      <div ref={pendingRef} tabIndex={-1} className="outline-none">
        <RegistrationPending
          registrations={pending}
          tournamentSlug={tournament.slug}
        />
      </div>
    );
  }

  const onlyPlayer = several ? null : players[0];
  const heading =
    onlyPlayer && !onlyPlayer.isSelf
      ? `Register ${onlyPlayer.firstName} — ${tournament.name}`
      : `Register — ${tournament.name}`;

  return (
    <div className="mx-auto max-w-lg">
      <h1 className="font-cinzel text-text-primary mb-4 text-xl font-semibold tracking-wider">
        {heading}
      </h1>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {several && (
          <fieldset className="card flex flex-col gap-2 p-6">
            <legend className="font-cinzel text-text-muted px-1 text-xs font-semibold tracking-widest uppercase">
              Who is playing?
            </legend>
            {players.map((player) => (
              <label
                key={player.id}
                className="font-lato text-text-secondary flex items-start gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={selected.includes(player.id)}
                  disabled={!!player.unavailable || busy}
                  onChange={(e) => toggle(player.id, e.target.checked)}
                />
                <span>
                  {player.name}
                  {player.unavailable && (
                    <span className="text-text-muted">
                      {" "}
                      ({player.unavailable})
                    </span>
                  )}
                </span>
              </label>
            ))}
            <p className="font-lato text-text-muted text-xs">
              Everyone you tick is paid for in one payment. Manage the players
              you look after under Settings, Dependents.
            </p>
          </fieldset>
        )}

        {entries.map((entry, index) => (
          <PlayerEntry
            key={entry.player.id}
            index={index}
            heading={several ? entry.player.name : null}
            playerName={entry.player.isSelf ? null : entry.player.firstName}
            saveUrl={
              entry.player.isSelf
                ? undefined
                : `/api/v1/me/dependents/${entry.player.id}`
            }
            tiers={entry.tiers}
            selectedTier={entry.tier.type}
            eligibilityError={entry.eligibilityError}
            serverError={serverErrors[entry.player.id] ?? null}
            missingFields={entry.missingFields}
            onTierChange={(tier) => {
              setTierBy((prev) => ({ ...prev, [entry.player.id]: tier }));
              setServerErrors((prev) => without(prev, entry.player.id));
            }}
            onProfileSaved={(updated) => {
              focusAfterSave.current = true;
              setProfiles((prev) => ({
                ...prev,
                [entry.player.id]: mergeProfile(
                  prev[entry.player.id] ?? null,
                  updated,
                ),
              }));
            }}
            onLeaveOut={
              entries.length > 1 ? () => toggle(entry.player.id, false) : null
            }
          />
        ))}

        {entries.length > 0 && (
          <div className="card flex flex-col gap-2 p-6">
            <h2 className="font-cinzel text-text-muted mb-1 text-xs font-semibold tracking-widest uppercase">
              Summary
            </h2>
            {entries.map((entry) => (
              <div
                key={entry.player.id}
                className="font-lato text-text-secondary flex justify-between text-sm"
              >
                <span>
                  {several
                    ? `${entry.player.name} — ${toTitleCase(entry.tier.label)}`
                    : `Entry Fee (${toTitleCase(entry.tier.label)})`}
                </span>
                <span>
                  {entry.tier.amount_cents === 0
                    ? "Free"
                    : formatRm(entry.tier.amount_cents)}
                </span>
              </div>
            ))}
            <div className="font-lato text-text-secondary flex justify-between text-sm">
              <span>Processing Fee</span>
              <span>{formatRmExact(processingCents)}</span>
            </div>
            <div className="font-cinzel text-text-primary border-border mt-1 flex justify-between border-t pt-2 text-sm font-bold">
              <span>Total</span>
              <span>
                {totalCents === 0 ? "Free" : formatRmExact(totalCents)}
              </span>
            </div>
          </div>
        )}

        {status === "error" && errorMessage && (
          <p
            className="font-lato text-center text-sm text-red-400"
            role="alert"
          >
            {errorMessage}
          </p>
        )}

        {!anyMissing && (
          <>
            {totalCents > 0 && (
              <p
                id="register-payment-note"
                className="font-lato text-text-secondary text-center text-xs"
              >
                You&apos;ll pay on CHIP, our payment provider, then come back
                here to see your registration.
              </p>
            )}
            <button
              ref={submitRef}
              type="submit"
              className="btn-primary w-full rounded-md"
              aria-describedby={
                totalCents > 0 ? "register-payment-note" : undefined
              }
              disabled={busy || entries.length === 0 || anyIneligible}
            >
              {status === "submitting"
                ? "Submitting…"
                : status === "redirecting"
                  ? "Redirecting to payment…"
                  : "Confirm & Pay"}
            </button>
          </>
        )}

        <p className="sr-only" role="status">
          {status === "submitting"
            ? "Submitting your registration…"
            : status === "redirecting"
              ? totalCents > 0
                ? "Taking you to CHIP to pay…"
                : "Confirming your registration…"
              : ""}
        </p>

        <Link
          href={`/tournaments/${tournament.slug}`}
          className="font-lato text-text-muted hover:text-text-secondary text-center text-sm transition-colors"
        >
          ← Back to tournament
        </Link>
      </form>
    </div>
  );
}
