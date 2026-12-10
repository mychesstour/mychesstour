import { apiLocale, errorText, type ErrorKey } from "@/i18n/api-locale";
import { formatRinggit, parseSentinel } from "@/services/payouts/format";

const NOT_ALLOWED: Record<string, ErrorKey> = {
  not_platform_distributed: "awardNotPlatform",
  tournament_not_published: "winnerTournamentNotPublished",
  tournament_cancelled: "winnerTournamentCancelled",
  cancellation_pending: "winnerCancellationPending",
  tournament_not_finished: "winnerNotFinished",
  winner_not_registered: "winnerNotParticipant",
  prize_not_declared: "winnerPrizeNotDeclared",
  pool_not_funded: "awardPoolNotFunded",
  winner_missing: "awardWinnerMissing",
  claim_deadline_passed: "awardClaimDeadlinePassed",
  winner_entry_closed: "awardWinnerEntryClosed",
};

const NOT_WITHDRAWABLE: Record<string, ErrorKey> = {
  approved: "awardApprovedNoWithdraw",
  rejected: "awardAlreadyRejected",
  withdrawn: "awardAlreadyWithdrawn",
};

export function describePrizeAwardRefusal(
  message: string | null | undefined,
): string | null {
  const parsed = parseSentinel(message);
  if (!parsed) return null;
  const detail = parsed.detail.trim();
  const money = (cents: number) => formatRinggit(cents, apiLocale());
  switch (parsed.sentinel) {
    case "PRIZE_AWARD_NOT_ALLOWED":
      return errorText(NOT_ALLOWED[detail] ?? "awardNotAllowed");
    case "PRIZE_AWARD_EXCEEDS_PRIZE": {
      const m = detail.match(
        /^(\d+) cents requested, (-?\d+) cents of this prize is left$/,
      );
      return m
        ? errorText("awardExceedsPrizeLeft", {
            amount: money(Math.max(0, Number(m[2]))),
          })
        : errorText("awardExceedsPrize");
    }
    case "PRIZE_AWARD_EXCEEDS_POOL": {
      const m = detail.match(
        /^(\d+) cents requested, (\d+) cents of the collected pool is uncommitted$/,
      );
      return m
        ? errorText("awardExceedsPoolLeft", {
            amount: money(Number(m[1])),
            left: money(Number(m[2])),
          })
        : errorText("awardExceedsPool");
    }
    case "PRIZE_AWARD_ALREADY_REVIEWED":
      return errorText("awardAlreadyReviewed");
    case "PRIZE_AWARD_WITHDRAWN":
      return errorText("awardWithdrawnByOrganizer");
    case "PRIZE_AWARD_NOT_WITHDRAWABLE":
      return errorText(NOT_WITHDRAWABLE[detail] ?? "awardNotWithdrawable");
    default:
      return null;
  }
}
