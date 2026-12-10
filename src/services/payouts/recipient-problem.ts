import { errorText, type ErrorKey } from "@/i18n/api-locale";

const RECIPIENT_PROBLEMS: Record<string, ErrorKey> = {
  organization_not_approved: "recipientNotApproved",
  entity_type_missing: "recipientEntityTypeMissing",
  agreement_not_current: "recipientAgreementNotCurrent",
  bank_account_not_verified: "recipientBankNotVerified",
};

const BLOCK_REASONS: Record<string, ErrorKey> = {
  tournament_not_found: "blockTournamentNotFound",
  tournament_cancelled: "blockTournamentCancelled",
  cancellation_pending: "blockCancellationPending",
  reschedule_pending: "blockReschedulePending",
  refund_pending: "blockRefundPending",
  chargeback_open: "blockChargebackOpen",
};

export function describeRecipientProblem(code: string): string {
  return errorText(RECIPIENT_PROBLEMS[code] ?? "recipientFallback");
}

export function describeBlockReason(code: string): string {
  return errorText(BLOCK_REASONS[code] ?? "blockFallback");
}

const EARLY_PAYOUT_PROBLEMS: Record<string, ErrorKey> = {
  tournament_not_published: "earlyNotPublished",
  beneficiary_set: "earlyBeneficiarySet",
  early_payout_limit_reached: "earlyLimitReached",
  early_payout_in_flight: "earlyInFlight",
  nothing_payable_early: "earlyNothingPayable",
};

export function describeEarlyPayoutProblem(code: string): string {
  return errorText(
    EARLY_PAYOUT_PROBLEMS[code] ??
      BLOCK_REASONS[code] ??
      RECIPIENT_PROBLEMS[code] ??
      "earlyFallback",
  );
}
