"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TournamentDetail, Restrictions } from "../../types";
import { formatRm, formatRmExact } from "@/app/[locale]/tournaments/utils";
import type {
  CheckoutResponse,
  PlayerProfile,
  RegistrationRequest,
} from "../types";
import {
  buildTiers,
  checkHardEligibility,
  getMissingProfileFields,
  getOptionalProfileFields,
  ratingContextOf,
  type TierOption,
} from "../_lib/tiers";
import type { PendingRegistration } from "./RegistrationPending";
import RegistrationPending from "./RegistrationPending";
import FeeForm, { type FeeRow } from "./FeeForm";
import DetailsForm, {
  type DetailsSection,
  type SavedDetails,
} from "./DetailsForm";
import type { CompletableField, IdField } from "../_lib/details";
import { useFeeDescriber } from "@/app/[locale]/tournaments/_components/useFeeDescriber";
import { countryName } from "@/lib/reference/countries";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { ageCountingOf } from "@/lib/tournaments/age-cutoff";
import OkuPrizeNote from "@/app/[locale]/tournaments/_components/OkuPrizeNote";

export type UnavailableReason =
  | "confirmed"
  | "withdrawn"
  | "agedOut"
  | "paidElsewhere";

export interface CartPlayer {
  id: string;
  firstName: string;
  name: string;
  isSelf: boolean;
  profile: PlayerProfile | null;
  unavailable: UnavailableReason | null;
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
}

type FormStatus = "idle" | "submitting" | "redirecting" | "success" | "error";

interface Entry {
  player: CartPlayer;
  tiers: TierOption[];
  tier: TierOption;
  eligibilityError: string | null;
  missingFields: CompletableField[];
  optionalFields: IdField[];
}

interface CheckoutErrorBody {
  error?: {
    code?: string;
    message?: string;
    now?: string;
    items?: { participant_id: string; message: string }[];
  };
}

function singlePlayer(
  userId: string,
  participant: FormParticipant | null,
  profile: PlayerProfile | null,
  labels: { you: string; myself: string },
): CartPlayer {
  return {
    id: participant?.id ?? userId,
    firstName: participant?.firstName ?? labels.you,
    name: participant?.isSelf === false ? participant.firstName : labels.myself,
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
    oku_verified: prev?.oku_verified ?? null,
    date_of_birth: updated.date_of_birth ?? prev?.date_of_birth ?? null,
    title: prev?.title ?? null,
    fide_standard_rating: prev?.fide_standard_rating ?? null,
    fide_rapid_rating: prev?.fide_rapid_rating ?? null,
    fide_blitz_rating: prev?.fide_blitz_rating ?? null,
    national_rating: prev?.national_rating ?? null,
    fide_id: updated.fide_id ?? prev?.fide_id ?? null,
    national_rating_id:
      updated.national_rating_id ?? prev?.national_rating_id ?? null,
    nationality: updated.nationality ?? prev?.nationality ?? null,
    id_last4: updated.id_last4 ?? prev?.id_last4 ?? null,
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
}: Props) {
  const t = useTranslations("Register");
  const tIneligible = useTranslations("Register.ineligible");
  const locale = useLocale();
  const router = useRouter();
  const describe = useFeeDescriber(tournament.timezone);
  const [players] = useState<CartPlayer[]>(
    () =>
      givenPlayers ?? [
        singlePlayer(userId, participant, playerProfile, {
          you: t("you"),
          myself: t("myself"),
        }),
      ],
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
  const [now, setNow] = useState(() => new Date());
  const [initialTiers] = useState<Record<string, number | undefined>>(() =>
    Object.fromEntries(
      players.map((p) => [
        p.id,
        buildTiers(tournament, restrictions, p.profile, now)[0]?.fee.id,
      ]),
    ),
  );
  const [tierBy, setTierBy] = useState<Record<string, number>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [typedIds, setTypedIds] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<FormStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingRegistration[] | null>(null);
  const focusAfterSave = useRef(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);

  const entries: Entry[] = useMemo(() => {
    const ageCounting = ageCountingOf(tournament);
    const rating = ratingContextOf(tournament);
    return players
      .filter((p) => selected.includes(p.id))
      .map((player) => {
        const profile = profiles[player.id] ?? null;
        const tiers = buildTiers(tournament, restrictions, profile, now);
        const wanted = tierBy[player.id] ?? initialTiers[player.id];
        const tier =
          tiers.find((option) => option.fee.id === wanted) ?? tiers[0];
        const ineligibility = checkHardEligibility(
          tier.fee,
          restrictions,
          profile,
          ageCounting,
          rating,
        );
        const eligibilityError = ineligibility
          ? tIneligible(ineligibility.key, {
              ...ineligibility.values,
              country: countryName(ineligibility.country, locale) ?? "",
              date: formatCalendarDate(ageCounting.date, undefined, locale),
            })
          : null;
        return {
          player,
          tiers,
          tier,
          eligibilityError,
          missingFields: eligibilityError
            ? []
            : getMissingProfileFields(tournament, profile),
          optionalFields: eligibilityError
            ? []
            : getOptionalProfileFields(tournament, profile),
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
    now,
    locale,
    tIneligible,
  ]);

  const totalCents = entries.reduce((sum, e) => sum + e.tier.amount_cents, 0);
  const anyIneligible = entries.some((e) => e.eligibilityError);
  const anyMissing = entries.some((e) => e.missingFields.length > 0);
  const unsavedId = entries.find(
    (e) => e.optionalFields.length > 0 && typedIds[e.player.id],
  );
  const busy = status === "submitting" || status === "redirecting";

  useEffect(() => {
    if (!focusAfterSave.current) return;
    focusAfterSave.current = false;
    if (submitRef.current && !submitRef.current.disabled) {
      submitRef.current.focus();
    } else {
      const refused = document.querySelector<HTMLElement>(
        '[id^="register-fee-tier"][aria-invalid="true"]',
      );
      (refused ?? document.getElementById("register-fee-tier"))?.focus();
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

  function applySaved(saved: SavedDetails, everyone: boolean) {
    focusAfterSave.current = everyone;
    setProfiles((prev) => ({
      ...prev,
      ...Object.fromEntries(
        Object.entries(saved).map(([id, updated]) => [
          id,
          mergeProfile(prev[id] ?? null, updated),
        ]),
      ),
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || entries.length === 0 || anyIneligible || anyMissing) return;
    if (unsavedId) {
      setErrorMessage(t("profile.unsavedId"));
      setStatus("error");
      return;
    }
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
                ? { entry_fee_id: entry.tier.fee.id }
                : {
                    entry_fee_id: entry.tier.fee.id,
                    participant_id: entry.player.id,
                  },
            ),
            total_cents: totalCents,
          } satisfies RegistrationRequest),
        },
      );
      const json: Partial<CheckoutResponse> & CheckoutErrorBody =
        await res.json();
      const nextUrl = json.data?.checkout_url ?? json.data?.redirect_url;
      if (res.ok && nextUrl) {
        setStatus("redirecting");
        window.location.assign(nextUrl);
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
              tier: entry?.tier.fee.tier ?? "standard",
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
      if (json.error?.code === "PRICE_CHANGED" && json.error.now) {
        setNow(new Date(json.error.now));
        router.refresh();
      }
      setServerErrors(
        Object.fromEntries(
          (json.error?.items ?? []).map((item) => [
            item.participant_id,
            item.message,
          ]),
        ),
      );
      setErrorMessage(json.error?.message ?? t("failed"));
      setStatus("error");
    } catch {
      setErrorMessage(t("networkError"));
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

  const feeRows = entries.map(
    ({ player, tiers, tier, eligibilityError }): FeeRow => ({
      id: player.id,
      heading: several ? player.name : null,
      playerName: player.isSelf ? null : player.firstName,
      tiers,
      tier,
      problem: eligibilityError ?? serverErrors[player.id] ?? null,
      onFeeChange: (feeId) => {
        setTierBy((prev) => ({ ...prev, [player.id]: feeId }));
        setServerErrors((prev) => without(prev, player.id));
      },
      onLeaveOut: entries.length > 1 ? () => toggle(player.id, false) : null,
    }),
  );
  const detailsSections = entries
    .filter(
      ({ missingFields, optionalFields }) =>
        missingFields.length > 0 || optionalFields.length > 0,
    )
    .map(
      ({ player, missingFields, optionalFields }): DetailsSection => ({
        id: player.id,
        heading: several ? player.name : null,
        playerName: player.isSelf ? null : player.firstName,
        saveUrl: player.isSelf
          ? "/api/v1/profile"
          : `/api/v1/me/dependents/${player.id}`,
        missing: missingFields,
        optional: optionalFields,
        dateOfBirth: profiles[player.id]?.date_of_birth ?? null,
        nationality: profiles[player.id]?.nationality ?? null,
        ratingCountry: tournament.venue.country,
      }),
    );

  const onlyPlayer = several ? null : players[0];
  const heading =
    onlyPlayer && !onlyPlayer.isSelf
      ? t("headingFor", {
          name: onlyPlayer.firstName,
          tournament: tournament.name,
        })
      : t("heading", { tournament: tournament.name });

  return (
    <div className="mx-auto max-w-lg">
      <h1 className="font-cinzel text-text-primary mb-4 text-xl font-semibold tracking-wider">
        {heading}
      </h1>
      {tournament.prizes?.some((category) => category.is_oku) && (
        <div className="mb-4">
          <OkuPrizeNote prizes={tournament.prizes} />
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {several && (
          <fieldset className="card flex flex-col gap-2 p-6">
            <legend className="font-cinzel text-text-muted px-1 text-xs font-semibold tracking-widest uppercase">
              {t("whoIsPlaying")}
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
                      ({t(`unavailable.${player.unavailable}`)})
                    </span>
                  )}
                </span>
              </label>
            ))}
            <p className="font-lato text-text-muted text-xs">
              {t("onePayment")}
            </p>
          </fieldset>
        )}

        <FeeForm rows={feeRows} describe={describe} now={now} />

        <DetailsForm
          sections={detailsSections}
          onSaved={applySaved}
          onOptionalTyped={(id, typed) => {
            setTypedIds((prev) => ({ ...prev, [id]: typed }));
            setStatus((prev) => (prev === "error" ? "idle" : prev));
          }}
        />

        {entries.length > 0 && (
          <div className="card flex flex-col gap-2 p-6">
            <h2 className="font-cinzel text-text-muted mb-1 text-xs font-semibold tracking-widest uppercase">
              {t("summary")}
            </h2>
            {entries.map((entry) => (
              <div
                key={entry.player.id}
                className="font-lato text-text-secondary flex justify-between text-sm"
              >
                <span>
                  {several
                    ? `${entry.player.name} — ${describe.label(entry.tier.fee.tier)}`
                    : t("entryFeeFor", {
                        tier: describe.label(entry.tier.fee.tier),
                      })}
                </span>
                <span>{formatRm(entry.tier.amount_cents, locale)}</span>
              </div>
            ))}
            <div className="font-cinzel text-text-primary border-border mt-1 flex justify-between border-t pt-2 text-sm font-bold">
              <span>{t("total")}</span>
              <span>
                {totalCents === 0
                  ? formatRm(0, locale)
                  : formatRmExact(totalCents, locale)}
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
                {t("payOnGateway")}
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
                ? t("submitting")
                : status === "redirecting"
                  ? t("redirecting")
                  : t("confirmPay")}
            </button>
          </>
        )}

        <p className="sr-only" role="status">
          {status === "submitting"
            ? t("statusSubmitting")
            : status === "redirecting"
              ? totalCents > 0
                ? t("statusToGateway")
                : t("statusConfirming")
              : ""}
        </p>

        <Link
          href={`/tournaments/${tournament.slug}`}
          className="font-lato text-text-muted hover:text-text-secondary text-center text-sm transition-colors"
        >
          {t("backLink")}
        </Link>
      </form>
    </div>
  );
}
