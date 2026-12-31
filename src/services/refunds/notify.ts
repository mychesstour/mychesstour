import { supabaseAdmin } from "@/services/supabase/admin";
import {
  sendRefundOutcomeEmail,
  sendRefundSummaryEmail,
} from "@/services/email/email";
import { describePaymentMethod } from "@/services/chip/payment-method-label";
import { fullName } from "@/services/email/participant-recipients";
import { recipientLocale } from "@/services/email/recipients";
import type { Enums } from "@/services/supabase/database";
import { translatorFor } from "@/i18n/translator";

export const REFUND_SUMMARY_MAX_WAIT = "24 hours";

const REFUND_LINE_COLUMNS = `
  id,
  reason,
  payment:payments!refunds_payment_id_registration_id_fkey(gross_amount_cents),
  registration:registrations!refunds_registration_id_fkey(
    participant:players!player_id(first_name, last_name, user_id)
  ),
  checkout_refund:checkout_refunds!checkout_refund_id(
    checkout_attempt:checkout_attempts!checkout_attempt_id(
      payment_method,
      payer_user_id,
      tournament_id,
      payer:users!payer_user_id(email, locale, ...players!user_id(first_name)),
      tournament:tournaments!tournament_id(name)
    )
  )`;

export interface SettleRefundResult {
  newly_settled?: boolean;
  newly_failed?: boolean;
}

export async function notifyRefundSettlement(
  checkoutRefundId: number,
  result: SettleRefundResult | null | undefined,
): Promise<void> {
  const completed = result?.newly_settled === true;
  if (!completed && result?.newly_failed !== true) return;

  try {
    const lines = await loadRefundLines(
      "checkout_refund_id",
      [checkoutRefundId],
      `Checkout refund ${checkoutRefundId}`,
    );
    if (!lines) return;

    if (lines.every((line) => line.reason === "duplicate_payment")) {
      const outcome = completed ? "completed" : "failed";
      await emailPayer(
        lines.map((line) => ({ ...line, outcome })),
        `Checkout refund ${checkoutRefundId}`,
      );
      return;
    }

    const { payer_user_id, tournament_id } =
      lines[0].checkout_refund.checkout_attempt;
    if (payer_user_id) await sendRefundSummary(payer_user_id, tournament_id);
  } catch (err) {
    console.error(
      `Checkout refund ${checkoutRefundId}: refund outcome email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function sendRefundSummary(
  payerUserId: string,
  tournamentId: string,
): Promise<void> {
  const context = `Refund summary for tournament ${tournamentId}`;
  try {
    const { data: claimed, error } = await supabaseAdmin.rpc(
      "claim_refund_summary",
      {
        p_payer_user_id: payerUserId,
        p_tournament_id: tournamentId,
        p_max_wait: REFUND_SUMMARY_MAX_WAIT,
      },
    );
    if (error) {
      console.error(`${context}: claim_refund_summary failed`, error.message);
      return;
    }
    if (claimed.length === 0) return;

    const outcomes = new Map(claimed.map((c) => [c.refund_id, c.outcome]));
    const lines = await loadRefundLines("id", [...outcomes.keys()], context);
    if (!lines) return;

    await emailPayer(
      lines.map((line) => ({
        ...line,
        outcome: outcomes.get(line.id) ?? "processing",
      })),
      context,
    );
  } catch (err) {
    console.error(
      `${context}: the email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

async function loadRefundLines(
  column: "id" | "checkout_refund_id",
  ids: number[],
  context: string,
) {
  const { data, error } = await supabaseAdmin
    .from("refunds")
    .select(REFUND_LINE_COLUMNS)
    .in(column, ids)
    .order("id");
  if (error || data.length === 0) {
    console.error(
      `${context}: failed to load refund outcome email data`,
      error?.message,
    );
    return null;
  }
  return data;
}

type RefundLine = NonNullable<
  Awaited<ReturnType<typeof loadRefundLines>>
>[number] & { outcome: Enums<"refund_outcome"> };

async function emailPayer(lines: RefundLine[], context: string): Promise<void> {
  const checkout = lines[0].checkout_refund.checkout_attempt;
  const payer = checkout.payer;
  const email = payer?.email;
  if (!email) {
    console.error(`${context}: no payer address for the refund outcome email`);
    return;
  }

  const locale = recipientLocale(payer?.locale);
  const recipientName = payer?.first_name ?? "";
  const tournamentName =
    checkout.tournament?.name ??
    translatorFor(locale)("Emails.tournamentFallback");
  const duplicate = lines.every((line) => line.reason === "duplicate_payment");

  if (lines.length > 1 && !duplicate) {
    await sendRefundSummaryEmail(
      email,
      {
        recipientName,
        tournamentName,
        refunds: lines.map((line) => ({
          playerName: fullName(line.registration?.participant ?? null, locale),
          amountCents: line.payment.gross_amount_cents,
          paymentMethod: describePaymentMethod(
            line.checkout_refund.checkout_attempt.payment_method,
            locale,
          ),
          outcome: line.outcome,
        })),
      },
      locale,
    );
    return;
  }

  const participants = lines.map((l) => l.registration?.participant ?? null);
  const onlyThePayer =
    participants.length === 1 &&
    (checkout.payer_user_id == null ||
      participants[0] == null ||
      participants[0].user_id === checkout.payer_user_id);

  await sendRefundOutcomeEmail(
    email,
    {
      recipientName,
      aboutPlayers: onlyThePayer
        ? []
        : participants.map((p) => fullName(p, locale)),
      tournamentName,
      amountCents: lines.reduce(
        (sum, line) => sum + line.payment.gross_amount_cents,
        0,
      ),
      paymentMethod: describePaymentMethod(checkout.payment_method, locale),
      completed: lines.every((line) => line.outcome === "completed"),
      duplicate,
    },
    locale,
  );
}
