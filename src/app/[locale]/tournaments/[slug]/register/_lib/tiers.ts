import type { TournamentDetail, Restrictions } from "../../types";
import type messages from "@/i18n/messages/en.json";
import { ageCountingOf, type AgeCounting } from "@/lib/tournaments/age-cutoff";
import {
  entryFeePrice,
  type EntryFee,
  type EntryFeeConditions,
} from "@/lib/tournaments/entry-fees";
import {
  checkAgeEligibility,
  checkRatingEligibility,
  hasUncheckedRating,
  ratingListForFormat,
  resolvePlayerRating,
} from "@/app/[locale]/tournaments/utils";
import type { RatingContext } from "@/app/[locale]/tournaments/utils";
import { countryName, nationalityMatches } from "@/lib/reference/countries";
import type { PlayerProfile } from "../types";
import type { CompletableField } from "../_components/CompleteProfilePrompt";

type IneligibilityKey =
  keyof (typeof messages)["Register"]["ineligible"];

export interface Ineligibility {
  key: IneligibilityKey;
  values?: Record<string, string | number>;
}

export interface TierOption {
  fee: EntryFee;
  amount_cents: number;
  eligible: boolean;
}

function lowest(...limits: (number | null | undefined)[]): number | null {
  const set = limits.filter((n): n is number => n != null);
  return set.length > 0 ? Math.min(...set) : null;
}

function highest(...limits: (number | null | undefined)[]): number | null {
  const set = limits.filter((n): n is number => n != null);
  return set.length > 0 ? Math.max(...set) : null;
}

export function checkHardEligibility(
  fee: EntryFeeConditions,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
  ageCounting: AgeCounting,
  rating: RatingContext,
): Ineligibility | null {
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

  if (
    fee.titles?.length &&
    (!profile?.title || !fee.titles.includes(profile.title))
  )
    return { key: "tierTitles", values: { titles: fee.titles.join(", ") } };
  if (
    restrictions?.titles?.length &&
    (!profile?.title || !restrictions.titles.includes(profile.title))
  )
    return {
      key: "tournamentTitles",
      values: { titles: restrictions.titles.join(", ") },
    };

  if (
    fee.nationality !== null &&
    profile?.nationality != null &&
    !nationalityMatches(fee.nationality, profile.nationality)
  )
    return {
      key: "nationality",
      values: { country: countryName(fee.nationality) },
    };

  if (fee.tier === "oku" && profile?.oku_verified !== true)
    return { key: "oku" };

  const ratingMin = fee.min_rating;
  const ratingMax = lowest(fee.max_rating, restrictions?.max_rating);
  if (ratingMax != null && hasUncheckedRating(profile, rating))
    return { key: "ratingUnchecked", values: { max: ratingMax } };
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

  const minAge = highest(fee.min_age, restrictions?.min_age);
  const maxAge = lowest(fee.max_age, restrictions?.max_age);
  if ((minAge != null || maxAge != null) && profile?.date_of_birth) {
    const ageResult = checkAgeEligibility(
      profile.date_of_birth,
      ageCounting,
      minAge,
      maxAge,
    );
    if (ageResult === "too_young")
      return {
        key: "tooYoung",
        values: { min: minAge ?? 0 },
      };
    if (ageResult === "too_old")
      return {
        key: "tooOld",
        values: { max: maxAge ?? 0 },
      };
  }

  return null;
}

export function getMissingProfileFields(
  fee: EntryFeeConditions,
  tournament: Pick<TournamentDetail, "is_fide_rated" | "is_national_rated">,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
): CompletableField[] {
  const missing = new Set<CompletableField>();

  const needsDob =
    fee.min_age != null ||
    fee.max_age != null ||
    restrictions?.min_age != null ||
    restrictions?.max_age != null;
  if (needsDob && !profile?.date_of_birth) missing.add("date_of_birth");

  if (restrictions?.gender != null && !profile?.gender) missing.add("gender");

  if (
    (fee.nationality !== null || restrictions?.nationality != null) &&
    !profile?.nationality
  )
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
): TierOption[] {
  const ageCounting = ageCountingOf(tournament);
  const rating = ratingContextOf(tournament);
  return tournament.entry_fees
    .map((fee) => ({
      fee,
      amount_cents: entryFeePrice(fee, now),
      eligible:
        checkHardEligibility(
          fee,
          restrictions,
          profile,
          ageCounting,
          rating,
        ) === null,
    }))
    .sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      return a.amount_cents - b.amount_cents || a.fee.id - b.fee.id;
    });
}
