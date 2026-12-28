import { NextResponse } from "next/server";
import { ageCountingOf, type AgeCutoff } from "@/lib/tournaments/age-cutoff";
import { entryFeePeriod, type EntryFee } from "@/lib/tournaments/entry-fees";
import {
  checkCompleteProfile,
  checkFeeTierEligibility,
  checkParticipantAge,
  checkRatedRequirements,
  checkRestrictions,
  normalizeRestrictions,
  type EligibilityProfile,
  type PlayerSubject,
} from "@/app/api/v1/tournaments/[slug]/registrations/validators";

export interface CheckoutTournament {
  id: string;
  name: string;
  entry_fees: EntryFee[];
  start_date: string;
  age_cutoff: AgeCutoff | null;
  restrictions: unknown;
  time_control_category: string | null;
  is_fide_rated: boolean | null;
  is_national_rated: boolean | null;
}

export interface CheckoutParticipant {
  id: string;
  subject: PlayerSubject | null;
  hasAccount: boolean;
  profile: EligibilityProfile | null;
}

export type ItemCheck =
  | { ok: true; feeTier: string }
  | { ok: false; response: NextResponse };

function invalidTier(message: string): ItemCheck {
  return {
    ok: false,
    response: NextResponse.json(
      { error: { code: "INVALID_FEE_TIER", message } },
      { status: 400 },
    ),
  };
}

export function checkItem(
  tournament: CheckoutTournament,
  entryFeeId: number,
  participant: CheckoutParticipant,
  now: Date,
): ItemCheck {
  const fee = tournament.entry_fees.find((f) => f.id === entryFeeId);
  if (!fee) return invalidTier(`Invalid entry fee: ${entryFeeId}`);

  const ageError = checkParticipantAge({
    has_account: participant.hasAccount,
    date_of_birth: participant.profile?.date_of_birth ?? null,
  });
  if (ageError) return { ok: false, response: ageError };

  const incomplete = checkCompleteProfile(
    participant.profile,
    participant.subject,
  );
  if (incomplete) return { ok: false, response: incomplete };

  const ageCounting = ageCountingOf(tournament);
  const ratingContext = {
    formatType: tournament.time_control_category ?? "",
    isFideRated: tournament.is_fide_rated === true,
    isMcfRated: tournament.is_national_rated === true,
  };

  const restrictions = normalizeRestrictions(tournament.restrictions);
  if (restrictions) {
    const restrictionError = checkRestrictions(
      restrictions,
      participant.profile,
      ratingContext,
      ageCounting,
      participant.subject,
    );
    if (restrictionError) return { ok: false, response: restrictionError };
  }

  const tierError = checkFeeTierEligibility(
    fee,
    participant.profile,
    ageCounting,
    ratingContext,
    participant.subject,
  );
  if (tierError) return { ok: false, response: tierError };

  const ratedError = checkRatedRequirements(
    {
      is_fide_rated: tournament.is_fide_rated === true,
      is_national_rated: tournament.is_national_rated === true,
    },
    participant.profile,
    participant.subject,
  );
  if (ratedError) return { ok: false, response: ratedError };

  const earlyBird =
    fee.tier === "standard" && entryFeePeriod(fee, now) === "early_bird";
  return { ok: true, feeTier: earlyBird ? "early_bird" : fee.tier };
}
