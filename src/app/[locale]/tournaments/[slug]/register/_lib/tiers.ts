import type { TournamentDetail, Restrictions } from "../../types";
import type messages from "@/i18n/messages/en.json";
import {
  checkAgeEligibility,
  checkRatingEligibility,
  ratingListForFormat,
  resolvePlayerRating,
} from "@/app/[locale]/tournaments/utils";
import type { RatingContext } from "@/app/[locale]/tournaments/utils";
import { countryName, nationalityMatches } from "@/lib/reference/countries";
import type { PlayerProfile } from "../types";
import type { CompletableField } from "../_components/CompleteProfilePrompt";

interface TierRestrictions {
  gender?: "female";
  oku?: boolean;
  titles?: string[];
  age_min?: number;
  age_max?: number;
  rating_min?: number;
  rating_max?: number;
}

type IneligibilityKey =
  keyof (typeof messages)["Register"]["ineligible"];

export interface Ineligibility {
  key: IneligibilityKey;
  values?: Record<string, string | number>;
}

type AdditionalTier = NonNullable<
  TournamentDetail["entry_fees"]["additional"]
>[number];

export interface TierDescriber {
  label: (type: string) => string;
  subtitle: (tier: AdditionalTier) => string | null;
}

export interface TierOption extends TierRestrictions {
  entry_fee_id: number;
  type: string;
  amount_cents: number;
  label: string;
  subtitle: string | null;
  expired: boolean;
  eligible: boolean;
}

export function checkHardEligibility(
  tier: TierRestrictions,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
  startDate: Date,
  rating: RatingContext,
): Ineligibility | null {
  if (tier.gender === "female" && profile?.gender === "male")
    return { key: "femaleTier" };
  if (
    restrictions?.gender != null &&
    profile?.gender != null &&
    profile.gender !== restrictions.gender
  )
    return {
      key: "tournamentGender",
      values: { gender: restrictions.gender },
    };

  if (
    restrictions?.nationality != null &&
    profile?.nationality != null &&
    !nationalityMatches(restrictions.nationality, profile.nationality)
  ) {
    const label =
      countryName(restrictions.nationality);
    return { key: "tournamentNationality", values: { country: label } };
  }

  if (tier.oku && profile?.oku_verified !== true) return { key: "oku" };

  if (
    tier.titles?.length &&
    (!profile?.title || !tier.titles.includes(profile.title))
  )
    return { key: "tierTitles", values: { titles: tier.titles.join(", ") } };
  if (
    restrictions?.titles?.length &&
    (!profile?.title || !restrictions.titles.includes(profile.title))
  )
    return {
      key: "tournamentTitles",
      values: { titles: restrictions.titles.join(", ") },
    };

  const ratingMin = tier.rating_min ?? null;
  const ratingMax = tier.rating_max ?? restrictions?.max_rating ?? null;
  if (ratingMin != null || ratingMax != null) {
    const playerRating = resolvePlayerRating(profile, rating);
    const ratingResult = checkRatingEligibility(
      playerRating,
      ratingMin,
      ratingMax,
    );
    if (ratingResult === "below_min")
      return playerRating == null
        ? {
            key: "ratingMissing",
            values: {
              min: ratingMin ?? 0,
              list: rating.isFideRated
                ? "fide"
                : rating.isMcfRated
                  ? "national"
                  : "either",
              format: ratingListForFormat(rating.formatType),
            },
          }
        : { key: "ratingMin", values: { min: ratingMin ?? 0 } };
    if (ratingResult === "above_max")
      return { key: "ratingMax", values: { max: ratingMax ?? 0 } };
  }

  const ageMin = tier.age_min ?? restrictions?.min_age ?? null;
  const ageMax = tier.age_max ?? restrictions?.max_age ?? null;
  if ((ageMin != null || ageMax != null) && profile?.date_of_birth) {
    const ageResult = checkAgeEligibility(
      new Date(profile.date_of_birth),
      startDate,
      ageMin,
      ageMax,
    );
    if (ageResult === "too_young")
      return { key: "tooYoung", values: { min: ageMin ?? 0 } };
    if (ageResult === "too_old")
      return { key: "tooOld", values: { max: ageMax ?? 0 } };
  }

  return null;
}

export function getMissingProfileFields(
  tier: TierRestrictions,
  tournament: Pick<TournamentDetail, "is_fide_rated" | "is_national_rated">,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
): CompletableField[] {
  const missing = new Set<CompletableField>();

  const needsDob =
    tier.age_min != null ||
    tier.age_max != null ||
    restrictions?.min_age != null ||
    restrictions?.max_age != null;
  if (needsDob && !profile?.date_of_birth) missing.add("date_of_birth");

  const needsGender = tier.gender === "female" || restrictions?.gender != null;
  if (needsGender && !profile?.gender) missing.add("gender");

  if (restrictions?.nationality != null && !profile?.nationality)
    missing.add("nationality");

  if (tournament.is_fide_rated && profile?.fide_id == null)
    missing.add("fide_id");
  if (tournament.is_national_rated && profile?.national_rating_id == null) missing.add("national_rating_id");

  return Array.from(missing);
}

export function ratingContextOf(tournament: TournamentDetail): RatingContext {
  return {
    formatType: tournament.format.type,
    isFideRated: tournament.is_fide_rated,
    isMcfRated: tournament.is_national_rated,
  };
}

export function buildTiers(
  tournament: TournamentDetail,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
  now: Date,
  describe: TierDescriber,
): TierOption[] {
  const startDate = new Date(tournament.start_date);
  const rating = ratingContextOf(tournament);
  const raw: Omit<TierOption, "eligible">[] = [
    {
      entry_fee_id: tournament.entry_fees.standard.entry_fee_id,
      type: "standard",
      amount_cents: tournament.entry_fees.standard.amount_cents,
      label: describe.label("standard"),
      subtitle: null,
      expired: false,
    },
    ...(tournament.entry_fees.additional ?? []).map((t) => ({
      entry_fee_id: t.entry_fee_id,
      type: t.type,
      amount_cents: t.amount_cents,
      label: describe.label(t.type),
      subtitle: describe.subtitle(t),
      expired: !!t.valid_until && new Date(t.valid_until) < now,
      gender: t.gender,
      oku: t.oku,
      titles: t.titles,
      age_min: t.age_min,
      age_max: t.age_max,
      rating_min: t.rating_min,
      rating_max: t.rating_max,
    })),
  ];

  return raw
    .map((t) => ({
      ...t,
      eligible:
        !t.expired &&
        checkHardEligibility(t, restrictions, profile, startDate, rating) ===
          null,
    }))
    .sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      return a.amount_cents - b.amount_cents;
    });
}
