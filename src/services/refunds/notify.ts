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
  refundId: string,
  result: SettleRefundResult | null | undefined,
): Promise<void> {
  const completed = result?.newly_settled === true;
  if (!completed && result?.newly_failed !== true) return;

  try {
    const { data, error } = await supabaseAdmin
      .from("refunds")
      .select(
        `payment:payments!refunds_payment_id_registration_id_fkey(gross_amount_cents),
         registration:registrations!refunds_registration_id_fkey(
           participant:players!player_id(first_name, last_name, user_id),
           tournament:tournaments(name),
           payment:payments!current_payment_id(
             ...checkout_attempts!checkout_attempt_id(
               payment_method,
               payer_user_id,
               payer:users!payer_user_id(email, locale, ...players!user_id(first_name))
             )
           )
         )`,
      )
      .eq("id", Number(refundId))
      .single();
    if (error || !data) {
      console.error(
        `Refund ${refundId}: failed to load refund outcome email data`,
        error?.message,
      );
      return;
    }

    const row = data;
    const payer = row.registration?.payment?.payer;
    const email = payer?.email;
    if (!email) {
      console.error(`Refund ${refundId}: no payer address for the refund outcome email`);
      return;
    }

    const registration = row.registration;
    const paidForSomeoneElse =
      registration?.payment?.payer_user_id != null &&
      registration.participant != null &&
      registration.payment.payer_user_id !== registration.participant.user_id;

    const locale = recipientLocale(payer?.locale);
    await sendRefundOutcomeEmail(
      email,
      {
        recipientName: payer?.first_name ?? "",
        aboutPlayer: paidForSomeoneElse
          ? fullName(registration.participant, locale)
          : null,
        tournamentName:
          row.registration?.tournament?.name ??
          translatorFor(locale)("Emails.tournamentFallback"),
        amountCents: row.payment.gross_amount_cents,
        paymentMethod: describePaymentMethod(
          row.registration?.payment?.payment_method,
          locale,
        ),
        completed,
      },
      locale,
    );
  } catch (err) {
    console.error(
      `Refund ${refundId}: refund outcome email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
