// The shapes the create/edit wizard works with: the state it holds (one per
// step, plus the snapshot persisted to sessionStorage between steps) and the
// canonical JSON those states are translated to and from on the way to the API.
//
// These live outside TournamentWizardContext so the modules that translate
// between wizard state and the API — entryFees.ts, restrictions.ts — and the
// server component that seeds an edit session can reference them without
// importing a "use client" module.

import type { PrizeFundingSource } from "@/lib/tournaments/prize-funding";
import type { RestrictionItem } from "@/lib/tournaments/restrictions";
import type { EntryFeeInput } from "@/lib/tournaments/entry-fees";

// =============================================
// WIZARD STATE
// =============================================

type WizardStepId =
  | "basic-info"
  | "format"
  | "fees"
  | "prizes"
  | "payout"
  | "review";

export interface WizardStep {
  id: WizardStepId;
}

export interface BasicInfoData {
  name: string;
  description: string;
  venueName: string;
  /**
   * ISO 3166-1 alpha-2 of the venue's country. Decides which regions the state
   * dropdown offers, and which payout rails the tournament's money will move on.
   */
  venueCountry: string;
  /**
   * The venue's state / province. Together with `venueCountry` this also decides
   * the timezone every date in the wizard is entered in — see timeZoneForRegion
   * in src/lib/tournaments/venues.ts. There is deliberately no separate `timezone` field:
   * the organizer states where the venue is, once.
   */
  venueState: string;
  venueCity: string;
}

/**
 * What a single restriction row constrains. One kind per row, so the two ends
 * of a rating range are two rows — which is why this is finer-grained than the
 * stored PersistedRestriction, whose "rating" item can carry both a min and a
 * max. See RESTRICTION_LABELS in restrictions.ts for the UI copy.
 */
export type RestrictionKind =
  | "max_age"
  | "max_rating"
  | "gender"
  | "nationality";

/**
 * One eligibility restriction row. Rows carry an id because, unlike fee tiers,
 * the same kind may legitimately appear more than once while being edited.
 * `value` is the raw field text for every kind — a rating, a gender, or a
 * country name — and is normalized on the way out by restrictions.ts.
 */
export interface Restriction {
  id: string;
  kind: RestrictionKind;
  value: string;
}

export interface ScheduleRow {
  id: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
}

export interface FormatData {
  formatType: string;
  system: string;
  rounds: number | "";
  baseTime: number | "";
  increment: number | "";
  delay: number | "";
  startDate: string;
  endDate: string;
  registrationDeadline: string;
  maxParticipants: number | "";
  fideRated: boolean;
  mcfRated: boolean;
  restrictions: Restriction[];
  schedule: ScheduleRow[];
}

/**
 * The fee tiers the wizard edits. `early_bird` is the standard fee's early-bird
 * price; the others are rows of `tournament_entry_fees`. These strings are also
 * what `registrations.fee_tier` records and what checkout matches a
 * registration against — see Wizard.tierTypes for the UI copy.
 */
export type TierType =
  | "early_bird"
  | "titled_players"
  | "rating_based"
  | "age_based"
  | "oku";

/**
 * A fee tier as the wizard edits it. No row id: the wizard offers each tier
 * type once (FeesStep only offers types not already present), so it is the
 * row key. Amounts are in ringgit and bounds may be "" while a field is
 * cleared; `ageTo` is the oldest age that qualifies, one under `max_age`.
 */
export interface FeeTier {
  type: TierType;
  amount: number | "";
  validUntil: string;
  /**
   * The `early_bird_until` instant this tier hydrated from, kept so an untouched
   * date is written back as it was: `validUntil` is only its calendar date.
   */
  validUntilSource?: string;
  titles: string[];
  ratingFrom: number | "";
  ratingTo: number | "";
  ageFrom: number | "";
  ageTo: number | "";
  periods?: FeePeriods;
}

export type FeePeriods = Pick<
  EntryFeeInput,
  | "early_bird_until"
  | "early_bird_discount_cents"
  | "late_from"
  | "late_fee_cents"
>;

export interface FeesData {
  standardFee: number | "";
  tiers: FeeTier[];
  /**
   * What the wizard has no editor for yet (a late fee, a nationality fee, a second
   * fee of one tier), carried through so a save doesn't delete it.
   */
  standardLate: Pick<EntryFeeInput, "late_from" | "late_fee_cents"> | null;
  preservedFees: EntryFeeInput[];
}

export interface PrizeRow {
  id: string;
  placement: string;
  amount: number | "";
}

export interface PrizeCategory {
  id: string;
  name: string;
  prizes: PrizeRow[];
  // Entry fees never fund prizes (see src/lib/tournaments/prize-funding.ts), so any
  // category carrying money must declare where that money comes from. Empty
  // string = not chosen yet; publish rejects that.
  fundingSource: PrizeFundingSource | "";
  funderName: string;
}

export interface SpecialPrize {
  id: string;
  name: string;
  amount: number | "";
  fundingSource: PrizeFundingSource | "";
  funderName: string;
}

export interface PrizesData {
  categories: PrizeCategory[];
  specialPrizes: SpecialPrize[];
}

/**
 * The optional payout beneficiary. Not part of the tournament body: a nomination is
 * its own write (PUT .../beneficiary), because it takes a permission that editing
 * a tournament doesn't.
 */
export interface PayoutData {
  beneficiaryOrgId: string | null;
  beneficiaryOrgName: string;
  /** What the server holds, so a save only nominates when this has changed. */
  savedBeneficiaryOrgId: string | null;
  accepted: boolean;
  // Whether it's locked is not stored here: it follows the edit stage
  // (isLocked("beneficiary")), which comes from the server on every load.
}

export interface PersistedState {
  basicInfoData: BasicInfoData;
  formatData: FormatData;
  feesData: FeesData;
  prizesData: PrizesData;
  /** Optional: a session saved before this step existed won't have it. */
  payoutData?: PayoutData;
  tournamentId: string | null;
  currentStepIndex: number;
  completedSteps: number[];
}

// =============================================
// RESTRICTIONS — normalized `tournaments.restrictions` JSON
// See restrictions.ts for the mapping to and from Restriction rows.
// =============================================

/**
 * The normalized shape consumed by normalizeRestrictions / checkRestrictions at
 * registration time. Persisting this rather than the UI labels is what makes
 * wizard-created restrictions actually enforce.
 */
export type PersistedRestriction = RestrictionItem;
