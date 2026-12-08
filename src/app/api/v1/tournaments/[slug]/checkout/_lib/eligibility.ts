import { NextResponse } from "next/server";
import type { EntryFees } from "@/app/[locale]/tournaments/types";
import {
  checkFeeTierEligibility,
  checkParticipantAge,
  checkRatedRequirements,
  checkRestrictions,
  normalizeRestrictions,
  type EligibilityProfile,
  type FeeTier,
  type PlayerSubject,
} from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import type { AccountType } from "@/app/[locale]/profile/types";

export interface CheckoutTournament {
  id: string;
  name: string;
  entry_fees: EntryFees;
  start_date: string;
  restrictions: unknown;
  format: unknown;
  is_fide_rated: boolean | null;
  is_mcf_rated: boolean | null;
}

export interface CheckoutParticipant {
  id: string;
  subject: PlayerSubject | null;
  accountType: AccountType | null;
  profile: EligibilityProfile | null;
}

type AdditionalTier = NonNullable<EntryFees["additional"]>[number];

type Tier =
  | (FeeTier & {
      type: "standard";
      amount_cents: number;
      valid_until?: undefined;
    })
  | AdditionalTier;

export type ItemCheck =
  | { ok: true; amountCents: number }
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

function findTier(fees: EntryFees, feeTier: string): Tier | null {
  if (feeTier === "standard") {
    return { type: "standard", amount_cents: fees.standard.amount_cents };
  }
  return (fees.additional ?? []).find((t) => t.type === feeTier) ?? null;
}

export function checkItem(
  tournament: CheckoutTournament,
  feeTier: string,
  participant: CheckoutParticipant,
  now: Date,
): ItemCheck {
  const tier = findTier(tournament.entry_fees, feeTier);
  if (!tier) return invalidTier(`Invalid fee tier: ${feeTier}`);
  if (tier.valid_until && new Date(tier.valid_until) < now) {
    return invalidTier("This fee tier has expired");
  }

  const ageError = checkParticipantAge({
    account_type: participant.accountType,
    date_of_birth: participant.profile?.date_of_birth ?? null,
  });
  if (ageError) return { ok: false, response: ageError };

  const startDate = new Date(tournament.start_date);
  const ratingContext = {
    formatType: (tournament.format as { type: string }).type,
    isFideRated: tournament.is_fide_rated === true,
    isMcfRated: tournament.is_mcf_rated === true,
  };

  const restrictions = normalizeRestrictions(tournament.restrictions);
  if (restrictions) {
    const restrictionError = checkRestrictions(
      restrictions,
      participant.profile,
      ratingContext,
      startDate,
      participant.subject,
    );
    if (restrictionError) return { ok: false, response: restrictionError };
  }

  const tierError = checkFeeTierEligibility(
    tier,
    participant.profile,
    startDate,
    ratingContext,
    participant.subject,
  );
  if (tierError) return { ok: false, response: tierError };

  const ratedError = checkRatedRequirements(
    {
      is_fide_rated: tournament.is_fide_rated === true,
      is_mcf_rated: tournament.is_mcf_rated === true,
    },
    participant.profile,
    participant.subject,
  );
  if (ratedError) return { ok: false, response: ratedError };

  return { ok: true, amountCents: tier.amount_cents };
}
