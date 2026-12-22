import { supabaseAdmin } from "@/services/supabase/admin";
import { sendRegistrationConfirmationEmail } from "@/services/email/email";
import { addRecipient, sendToAll } from "@/services/email/recipients";
import {
  loadParticipantRecipients,
  nameForRecipient,
} from "@/services/email/participant-recipients";
import { formatCalendarDateRange, resolveTimeZone } from "@/lib/tournaments/datetime";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import { hasDates } from "@/lib/tournaments/scheduled";

export async function notifyRegistrationConfirmed(registrationId: string): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("registrations")
      .select(
        `status, player_id,
         tournament:tournaments(name, slug, start_date, end_date, timezone, venue_name, venue_state),
         payment:payments!current_payment_id(gross_amount_cents, ...checkout_attempts!checkout_attempt_id(payer:users!payer_user_id(email, locale, ...players!user_id(first_name))))`,
      )
      .eq("id", registrationId)
      .single();
    if (error || !data) {
      console.error(
        `Registration ${registrationId}: failed to load confirmation email data`,
        error?.message,
      );
      return;
    }
    const reg = data;
    if (reg.status !== "confirmed") {
      console.error(
        `Registration ${registrationId}: confirmation email requested for status ${reg.status}`,
      );
      return;
    }
    if (!reg.player_id || !reg.tournament) {
      console.error(
        `Registration ${registrationId}: no participant or tournament for the confirmation email`,
      );
      return;
    }

    const contacts = await loadParticipantRecipients(reg.player_id);
    if (!contacts) return;
    addRecipient(
      contacts.recipients,
      reg.payment?.payer?.email,
      reg.payment?.payer?.first_name,
      reg.payment?.payer?.locale,
    );
    if (contacts.recipients.size === 0) {
      console.error(
        `Registration ${registrationId}: no player, guardian or payer address for the confirmation email`,
      );
      return;
    }

    const t = reg.tournament;
    if (!hasDates(t)) {
      console.error(
        `Registration ${registrationId}: the tournament has no dates for the confirmation email`,
      );
      return;
    }
    const details = (locale: Locale) => ({
      tournamentName:
        t.name ?? translatorFor(locale)("Emails.tournamentFallback"),
      tournamentSlug: t.slug,
      tournamentDates: formatCalendarDateRange(
        t.start_date,
        t.end_date,
        resolveTimeZone(t.timezone),
        locale,
      ),
      venue: [t.venue_name, t.venue_state].filter(Boolean).join(", "),
      feePaidCents: reg.payment?.gross_amount_cents ?? 0,
    });
    await sendToAll(
      contacts.recipients,
      (r) =>
        sendRegistrationConfirmationEmail(r.email, {
          ...details(r.locale),
          recipientName: r.name,
          aboutPlayer: nameForRecipient(contacts, r),
        }, r.locale),
      `confirmation email(s) for registration ${registrationId}`,
    );
  } catch (err) {
    console.error(
      `Registration ${registrationId}: confirmation email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
