import { apiLocale, type ErrorKey } from "@/i18n/api-locale";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";

const REASONS: Record<string, ErrorKey> = {
  insufficient_available_balance: "payoutInsufficientBalance",
  bank_account_not_verified: "payoutBankNotVerified",
  tournament_cancelled: "payoutTournamentCancelled",
  send_instruction_rejected: "payoutTransferRejected",
  send_instruction_deleted: "payoutTransferWithdrawn",
  send_instruction_failed: "payoutTransferFailed",
  superseded_by_late_paid: "payoutSupersededByLatePaid",
};

export function describePayoutFailure(
  reason: string | null | undefined,
  locale: Locale = apiLocale(),
): string {
  const key = (reason && REASONS[reason]) || "payoutTransferFailed";
  return translatorFor(locale)(`Errors.${key}`);
}
