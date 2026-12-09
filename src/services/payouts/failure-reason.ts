import { errorText, type ErrorKey } from "@/i18n/api-locale";

const REASONS: Record<string, ErrorKey> = {
  insufficient_available_balance: "payoutInsufficientBalance",
  bank_account_not_verified: "payoutBankNotVerified",
  tournament_cancelled: "payoutTournamentCancelled",
  send_instruction_rejected: "payoutTransferRejected",
  send_instruction_deleted: "payoutTransferWithdrawn",
  send_instruction_failed: "payoutTransferFailed",
};

export function describePayoutFailure(reason: string | null | undefined): string {
  return errorText((reason && REASONS[reason]) || "payoutTransferFailed");
}
