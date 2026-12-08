import type { TournamentDetail, Restrictions } from "../../types";
import {
  toTitleCase,
  checkAgeEligibility,
  checkRatingEligibility,
  describeRatingList,
  resolvePlayerRating,
} from "@/app/[locale]/tournaments/utils";
import type { RatingContext } from "@/app/[locale]/tournaments/utils";
import { nationalityMatches, resolveCountry } from "@/lib/reference/countries";
import { formatInstantDate, resolveTimeZone } from "@/lib/tournaments/datetime";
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

export interface TierOption extends TierRestrictions {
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
): string | null {
  if (tier.gender === "female" && profile?.gender === "male")
    return "This fee is for female players only.";
  if (
    restrictions?.gender != null &&
    profile?.gender != null &&
    profile.gender !== restrictions.gender
  )
    return `This tournament is for ${restrictions.gender} players only.`;

  if (
    restrictions?.nationality != null &&
    profile?.nationality != null &&
    !nationalityMatches(restrictions.nationality, profile.nationality)
  ) {
    const label =
      resolveCountry(restrictions.nationality)?.name ??
      restrictions.nationality;
    return `This tournament is for ${label} players only.`;
  }

  if (tier.oku && profile?.oku_status !== "verified")
    return "This fee is for verified OKU players only — get verified in Settings.";

  if (
    tier.titles?.length &&
    (!profile?.title || !tier.titles.includes(profile.title))
  )
    return `This fee is for titled players only (${tier.titles.join(", ")}).`;
  if (
    restrictions?.titles?.length &&
    (!profile?.title || !restrictions.titles.includes(profile.title))
  )
    return `This tournament is for titled players only (${restrictions.titles.join(", ")}).`;

  const ratingMin = tier.rating_min ?? restrictions?.min_rating ?? null;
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
        ? `This fee requires a rating of at least ${ratingMin}, and your profile has no ${describeRatingList(rating)} rating.`
        : `This fee requires a minimum rating of ${ratingMin}.`;
    if (ratingResult === "above_max")
      return `Your rating exceeds the maximum for this fee (${ratingMax}).`;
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
      return `You must be at least ${ageMin} years old on the tournament start date for this tier.`;
    if (ageResult === "too_old")
      return `You must not turn ${ageMax} before the tournament start date for this tier.`;
  }

  return null;
}

export function getMissingProfileFields(
  tier: TierRestrictions,
  tournament: Pick<TournamentDetail, "is_fide_rated" | "is_mcf_rated">,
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
  if (tournament.is_mcf_rated && profile?.mcf_id == null) missing.add("mcf_id");

  return Array.from(missing);
}

export function ratingContextOf(tournament: TournamentDetail): RatingContext {
  return {
    formatType: tournament.format.type,
    isFideRated: tournament.is_fide_rated,
    isMcfRated: tournament.is_mcf_rated,
  };
}

function tierSubtitle(
  tier: NonNullable<TournamentDetail["entry_fees"]["additional"]>[number],
  timezone: string,
): string | null {
  const parts: string[] = [];
  if (tier.valid_until)
    parts.push(
      `until ${formatInstantDate(tier.valid_until, resolveTimeZone(timezone))}`,
    );
  if (tier.age_min != null && tier.age_max != null)
    parts.push(`age ${tier.age_min}–${tier.age_max}`);
  else if (tier.age_min != null) parts.push(`age ${tier.age_min}+`);
  else if (tier.age_max != null) parts.push(`up to age ${tier.age_max}`);
  if (tier.rating_min != null && tier.rating_max != null)
    parts.push(`rating ${tier.rating_min}–${tier.rating_max}`);
  else if (tier.rating_min != null) parts.push(`rating ${tier.rating_min}+`);
  else if (tier.rating_max != null)
    parts.push(`rating up to ${tier.rating_max}`);
  if (tier.gender === "female") parts.push("female only");
  if (tier.oku) parts.push("OKU");
  if (tier.titles?.length) parts.push(tier.titles.join(", "));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function buildTiers(
  tournament: TournamentDetail,
  restrictions: Restrictions | null,
  profile: PlayerProfile | null,
  now: Date,
): TierOption[] {
  const startDate = new Date(tournament.start_date);
  const rating = ratingContextOf(tournament);
  const raw: Omit<TierOption, "eligible">[] = [
    {
      type: "standard",
      amount_cents: tournament.entry_fees.standard.amount_cents,
      label: "Standard",
      subtitle: null,
      expired: false,
    },
    ...(tournament.entry_fees.additional ?? []).map((t) => ({
      type: t.type,
      amount_cents: t.amount_cents,
      label: toTitleCase(t.type),
      subtitle: tierSubtitle(t, tournament.timezone),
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
