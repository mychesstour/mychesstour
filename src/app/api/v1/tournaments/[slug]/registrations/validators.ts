import type { AgeCounting } from "@/lib/tournaments/age-cutoff";
import { NextResponse } from "next/server";
import type { ChessTitle } from "@/app/[locale]/tournaments/types";
import type { Restrictions } from "@/app/[locale]/tournaments/[slug]/types";
import {
  checkAgeEligibility,
  checkRatingEligibility,
  describeRatingList,
  resolvePlayerRating,
} from "@/app/[locale]/tournaments/utils";
import type { RatingContext } from "@/app/[locale]/tournaments/utils";
import type { EntryFeeConditions } from "@/lib/tournaments/entry-fees";
import {
  missingRequiredDetails,
  type RequiredDetail,
} from "@/lib/profile/required-details";
import { countryName, nationalityMatches } from "@/lib/reference/countries";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { translatorFor } from "@/i18n/translator";
import { apiLocale, errorText } from "@/i18n/api-locale";

export interface EligibilityProfile {
  date_of_birth: string | null;
  gender: string | null;
  oku_verified: boolean | null;
  title: string | null;
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  fide_blitz_rating: number | null;
  national_rating: number | null;
  fide_id: number | null;
  national_rating_id: number | null;
  nationality: string | null;
  id_last4: string | null;
}

function cutoffLabel({ date }: AgeCounting): string {
  return formatCalendarDate(date, undefined, apiLocale());
}

export interface PlayerSubject {
  name: string;
}

function about(subject: PlayerSubject | null) {
  return subject
    ? { subject: "other", name: subject.name }
    : { subject: "self", name: "" };
}

type RawRestrictionItem = {
  type: string;
  min?: number;
  max?: number;
  value?: string;
};

function hasAnyRestriction(r: Restrictions): boolean {
  return (
    r.max_rating != null ||
    r.min_age != null ||
    r.max_age != null ||
    !!r.gender ||
    !!r.nationality
  );
}

export function normalizeRestrictions(raw: unknown): Restrictions | null {
  if (!raw) return null;
  if (!Array.isArray(raw)) {
    const obj = raw as Restrictions;
    return hasAnyRestriction(obj) ? obj : null;
  }

  const result: Restrictions = {};
  for (const item of raw as RawRestrictionItem[]) {
    switch (item.type) {
      case "rating":
        if (item.max != null) result.max_rating = item.max;
        break;
      case "age":
        if (item.min != null) result.min_age = item.min;
        if (item.max != null) result.max_age = item.max;
        break;
      case "gender":
        if (item.value != null) result.gender = item.value;
        break;
      case "nationality":
        if (item.value != null) result.nationality = item.value;
        break;
    }
  }
  return hasAnyRestriction(result) ? result : null;
}

export interface Participant {
  has_account: boolean;
  date_of_birth: string | null;
}

export function checkParticipantAge(
  participant: Participant,
  today?: string,
): NextResponse | null {
  if (
    !participant.has_account ||
    participant.date_of_birth == null ||
    !isUnderAdultAge(participant.date_of_birth, today)
  ) {
    return null;
  }
  return NextResponse.json(
    {
      error: {
        code: "UNDER_18",
        message: translatorFor(apiLocale())("Validation.under18SelfAccount"),
      },
    },
    { status: 422 },
  );
}

export function incompleteProfileResponse(
  missing: readonly RequiredDetail[],
  subject: PlayerSubject | null,
): NextResponse {
  const locale = apiLocale();
  const t = translatorFor(locale);
  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: errorText("profileIncomplete", {
          ...about(subject),
          details: new Intl.ListFormat(locale).format(
            missing.map((detail) => t(`RequiredDetails.${detail}`)),
          ),
        }),
      },
    },
    { status: 422 },
  );
}

export function checkCompleteProfile(
  profile: EligibilityProfile | null,
  subject: PlayerSubject | null = null,
): NextResponse | null {
  const missing = missingRequiredDetails(profile);
  return missing.length > 0
    ? incompleteProfileResponse(missing, subject)
    : null;
}

export function checkRestrictions(
  restrictions: Restrictions,
  profile: EligibilityProfile | null,
  rating: RatingContext,
  ageCounting: AgeCounting,
  subject: PlayerSubject | null = null,
): NextResponse | null {
  if (restrictions.gender != null && profile?.gender !== restrictions.gender) {
    return NextResponse.json(
      {
        error: {
          code: "ELIGIBILITY_ERROR",
          message: errorText("eligibilityGender", {
            gender: restrictions.gender,
          }),
        },
      },
      { status: 422 },
    );
  }

  if (restrictions.nationality != null) {
    // A missing nationality is self-serviceable (fixed via the inline prompt),
    // so it's a fixable VALIDATION_ERROR; a mismatch is a hard ELIGIBILITY_ERROR.
    if (profile?.nationality == null) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("eligibilityNationalityMissing", about(subject)),
          },
        },
        { status: 422 },
      );
    }
    if (!nationalityMatches(restrictions.nationality, profile.nationality)) {
      const label = countryName(restrictions.nationality, apiLocale());
      return NextResponse.json(
        {
          error: {
            code: "ELIGIBILITY_ERROR",
            message: errorText("eligibilityNationality", { country: label }),
          },
        },
        { status: 422 },
      );
    }
  }

  if ((restrictions.titles?.length ?? 0) > 0) {
    if (
      !profile?.title ||
      !restrictions.titles!.includes(profile.title as ChessTitle)
    ) {
      return NextResponse.json(
        {
          error: {
            code: "ELIGIBILITY_ERROR",
            message: errorText("eligibilityTitles", {
              titles: restrictions.titles!.join(", "),
            }),
          },
        },
        { status: 422 },
      );
    }
  }

  if (restrictions.max_rating != null) {
    const ratingResult = checkRatingEligibility(
      resolvePlayerRating(profile, rating),
      null,
      restrictions.max_rating,
    );

    if (ratingResult === "above_max") {
      return NextResponse.json(
        {
          error: {
            code: "ELIGIBILITY_ERROR",
            message: errorText("eligibilityMaxRating", {
              ...about(subject),
              rating: restrictions.max_rating ?? 0,
            }),
          },
        },
        { status: 422 },
      );
    }
  }

  if (restrictions.min_age != null || restrictions.max_age != null) {
    if (!profile?.date_of_birth) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("eligibilityDobMissing", about(subject)),
          },
        },
        { status: 422 },
      );
    }

    const ageResult = checkAgeEligibility(
      profile.date_of_birth,
      ageCounting,
      restrictions.min_age ?? null,
      restrictions.max_age ?? null,
    );

    if (ageResult === "too_young") {
      return NextResponse.json(
        {
          error: {
            code: "ELIGIBILITY_ERROR",
            message: errorText("eligibilityTooYoung", {
              ...about(subject),
              age: restrictions.min_age ?? 0,
              date: cutoffLabel(ageCounting),
            }),
          },
        },
        { status: 422 },
      );
    }

    if (ageResult === "too_old") {
      return NextResponse.json(
        {
          error: {
            code: "ELIGIBILITY_ERROR",
            message: errorText("eligibilityTooOld", {
              ...about(subject),
              age: restrictions.max_age ?? 0,
              date: cutoffLabel(ageCounting),
            }),
          },
        },
        { status: 422 },
      );
    }
  }

  return null;
}

/**
 * Whether the player may pay `fee`. `rating` names the list a
 * rating-based fee is judged against — the tournament's format plus which
 * federation rates it (see resolvePlayerRating), the same way checkRestrictions
 * does.
 */
export function checkFeeTierEligibility(
  fee: EntryFeeConditions,
  profile: EligibilityProfile | null,
  ageCounting: AgeCounting,
  rating: RatingContext,
  subject: PlayerSubject | null = null,
): NextResponse | null {
  if (
    fee.titles?.length &&
    (!profile?.title || !fee.titles.includes(profile.title as ChessTitle))
  ) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_FEE_TIER",
          message: errorText("tierTitles", { titles: fee.titles.join(", ") }),
        },
      },
      { status: 400 },
    );
  }

  if (fee.nationality !== null) {
    if (profile?.nationality == null) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("tierNationalityMissing", about(subject)),
          },
        },
        { status: 422 },
      );
    }
    if (!nationalityMatches(fee.nationality, profile.nationality)) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_FEE_TIER",
            message: errorText("tierNationality", {
              country: countryName(fee.nationality, apiLocale()),
            }),
          },
        },
        { status: 400 },
      );
    }
  }

  if (fee.tier === "oku" && profile?.oku_verified !== true) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_FEE_TIER",
          message: errorText("tierOku"),
        },
      },
      { status: 400 },
    );
  }

  if (fee.min_rating != null || fee.max_rating != null) {
    const playerRating = resolvePlayerRating(profile, rating);
    const ratingResult = checkRatingEligibility(
      playerRating,
      fee.min_rating,
      fee.max_rating,
    );

    // A rating isn't self-serviceable (FIDE ratings are synced, national ones
    // come from the federation), so a missing one is a hard block for a tier
    // with a floor rather than a fixable VALIDATION_ERROR.
    if (ratingResult === "below_min") {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_FEE_TIER",
            message:
              playerRating == null
                ? errorText("tierMinRatingNone", {
                    ...about(subject),
                    rating: fee.min_rating ?? 0,
                    list: describeRatingList(rating),
                  })
                : errorText("tierMinRating", { rating: fee.min_rating ?? 0 }),
          },
        },
        { status: 400 },
      );
    }

    if (ratingResult === "above_max") {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_FEE_TIER",
            message: errorText("tierMaxRating", {
              ...about(subject),
              rating: fee.max_rating ?? 0,
            }),
          },
        },
        { status: 400 },
      );
    }
  }

  if (fee.min_age != null || fee.max_age != null) {
    if (!profile?.date_of_birth) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("tierDobMissing", about(subject)),
          },
        },
        { status: 422 },
      );
    }

    const ageResult = checkAgeEligibility(
      profile.date_of_birth,
      ageCounting,
      fee.min_age,
      fee.max_age,
    );

    if (ageResult === "too_young") {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_FEE_TIER",
            message: errorText("tierTooYoung", {
              ...about(subject),
              age: fee.min_age ?? 0,
              date: cutoffLabel(ageCounting),
            }),
          },
        },
        { status: 400 },
      );
    }

    if (ageResult === "too_old") {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_FEE_TIER",
            message: errorText("tierTooOld", {
              ...about(subject),
              age: fee.max_age ?? 0,
              date: cutoffLabel(ageCounting),
            }),
          },
        },
        { status: 400 },
      );
    }
  }

  return null;
}

/**
 * A FIDE-rated tournament requires the player to have a FIDE ID, and an MCF-rated
 * tournament requires an MCF ID, so the result can be submitted to the federation
 * for rating. Both IDs are self-serviceable (set once in the profile), so a missing
 * one is a fixable VALIDATION_ERROR rather than a hard ELIGIBILITY_ERROR.
 */
export function checkRatedRequirements(
  flags: { is_fide_rated: boolean; is_national_rated: boolean },
  profile: EligibilityProfile | null,
  subject: PlayerSubject | null = null,
): NextResponse | null {
  if (flags.is_fide_rated && profile?.fide_id == null) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("fideIdMissing", about(subject)),
        },
      },
      { status: 422 },
    );
  }

  if (flags.is_national_rated && profile?.national_rating_id == null) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("mcfIdMissing", about(subject)),
        },
      },
      { status: 422 },
    );
  }

  return null;
}
