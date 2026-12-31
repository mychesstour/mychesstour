import { supabaseAdmin } from "@/services/supabase/admin";
import { sendRefundOutcomeEmail } from "@/services/email/email";
import { describePaymentMethod } from "@/services/chip/payment-method-label";
import { fullName } from "@/services/email/participant-recipients";
import { recipientLocale } from "@/services/email/recipients";
import { translatorFor } from "@/i18n/translator";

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
    const { data, error } = await supabaseAdmin
      .from("checkout_refunds")
      .select(
        `checkout_attempt:checkout_attempts!checkout_attempt_id(
           payment_method,
           payer_user_id,
           payer:users!payer_user_id(email, locale, ...players!user_id(first_name)),
           tournament:tournaments!tournament_id(name)
         ),
         refunds!checkout_refund_id(
           id,
           reason,
           payment:payments!refunds_payment_id_registration_id_fkey(gross_amount_cents),
           registration:registrations!refunds_registration_id_fkey(
             participant:players!player_id(first_name, last_name, user_id)
           )
         )`,
      )
      .eq("id", checkoutRefundId)
      .order("id", { referencedTable: "refunds" })
      .single();
    if (error || !data) {
      console.error(
        `Checkout refund ${checkoutRefundId}: failed to load refund outcome email data`,
        error?.message,
      );
      return;
    }

    const { checkout_attempt: checkout, refunds } = data;
    const payer = checkout.payer;
    const email = payer?.email;
    if (!email) {
      console.error(
        `Checkout refund ${checkoutRefundId}: no payer address for the refund outcome email`,
      );
      return;
    }

    const locale = recipientLocale(payer?.locale);
    const participants = refunds.map((r) => r.registration?.participant ?? null);
    const onlyThePayer =
      participants.length === 1 &&
      (checkout.payer_user_id == null ||
        participants[0] == null ||
        participants[0].user_id === checkout.payer_user_id);

    await sendRefundOutcomeEmail(
      email,
      {
        recipientName: payer?.first_name ?? "",
        aboutPlayers: onlyThePayer
          ? []
          : participants.map((p) => fullName(p, locale)),
        tournamentName:
          checkout.tournament?.name ??
          translatorFor(locale)("Emails.tournamentFallback"),
        amountCents: refunds.reduce(
          (sum, r) => sum + r.payment.gross_amount_cents,
          0,
        ),
        paymentMethod: describePaymentMethod(checkout.payment_method, locale),
        completed,
        duplicate: refunds.every((r) => r.reason === "duplicate_payment"),
      },
      locale,
    );
  } catch (err) {
    console.error(
      `Checkout refund ${checkoutRefundId}: refund outcome email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
