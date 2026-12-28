import { supabaseAdmin } from "@/services/supabase/admin";
import {
  sendRegistrationConfirmationEmail,
  type ConfirmedEntry,
} from "@/services/email/email";
import {
  addRecipient,
  sendToAll,
  type EmailRecipient,
} from "@/services/email/recipients";
import {
  fullName,
  loadParticipantRecipientsFor,
  nameForRecipient,
  type ParticipantRecipients,
} from "@/services/email/participant-recipients";
import {
  formatCalendarDateRange,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import { hasDates } from "@/lib/tournaments/scheduled";

const CONFIRMATION_COLUMNS = `id, status, player_id,
  tournament:tournaments(name, slug, start_date, end_date, timezone, venue_name, venue_state),
  payment:payments!current_payment_id(gross_amount_cents, ...checkout_attempts!checkout_attempt_id(payer:users!payer_user_id(email, locale, ...players!user_id(first_name))))`;

interface RecipientEntries {
  contacts: ParticipantRecipients;
  feePaidCents: number;
}

export async function notifyRegistrationsConfirmed(
  registrationIds: string[],
): Promise<void> {
  if (registrationIds.length === 0) return;
  const label = `Registration(s) ${registrationIds.join(", ")}`;
  try {
    const { data, error } = await supabaseAdmin
      .from("registrations")
      .select(CONFIRMATION_COLUMNS)
      .in("id", registrationIds);
    if (error || !data) {
      console.error(
        `${label}: failed to load confirmation email data`,
        error?.message,
      );
      return;
    }

    const registrations = registrationIds.flatMap((id) => {
      const reg = data.find((row) => row.id === id);
      if (reg?.status === "confirmed" && reg.player_id && reg.tournament) {
        return [{ ...reg, player_id: reg.player_id }];
      }
      console.error(
        `Registration ${id}: no confirmation email, status ${reg?.status ?? "unknown"}, participant ${reg?.player_id ?? "none"}`,
      );
      return [];
    });
    const tournament = registrations[0]?.tournament;
    if (!tournament) return;
    if (!hasDates(tournament)) {
      console.error(
        `${label}: the tournament has no dates for the confirmation email`,
      );
      return;
    }

    const contactsByPlayer = await loadParticipantRecipientsFor(
      registrations.map((reg) => reg.player_id),
    );
    if (!contactsByPlayer) return;

    const recipients = new Map<string, EmailRecipient>();
    const entriesByAddress = new Map<string, RecipientEntries[]>();
    for (const reg of registrations) {
      const contacts = contactsByPlayer.get(reg.player_id);
      if (!contacts) {
        console.error(
          `Registration ${reg.id}: failed to load who to email about its player`,
        );
        continue;
      }
      const told = new Map(contacts.recipients);
      const payer = reg.payment?.payer;
      addRecipient(told, payer?.email, payer?.first_name, payer?.locale);
      const entry = {
        contacts,
        feePaidCents: reg.payment?.gross_amount_cents ?? 0,
      };
      for (const [address, recipient] of told) {
        if (!recipients.has(address)) recipients.set(address, recipient);
        entriesByAddress.set(address, [
          ...(entriesByAddress.get(address) ?? []),
          entry,
        ]);
      }
    }
    if (recipients.size === 0) {
      console.error(
        `${label}: no player, guardian or payer address for the confirmation email`,
      );
      return;
    }

    const details = (locale: Locale) => ({
      tournamentName:
        tournament.name ?? translatorFor(locale)("Emails.tournamentFallback"),
      tournamentSlug: tournament.slug,
      tournamentDates: formatCalendarDateRange(
        tournament.start_date,
        tournament.end_date,
        resolveTimeZone(tournament.timezone),
        locale,
      ),
      venue: [tournament.venue_name, tournament.venue_state]
        .filter(Boolean)
        .join(", "),
    });
    const entriesFor = (recipient: EmailRecipient): ConfirmedEntry[] =>
      (entriesByAddress.get(recipient.email.toLowerCase()) ?? []).map(
        ({ contacts, feePaidCents }) => ({
          playerName: fullName(contacts.participant, recipient.locale),
          isRecipient: nameForRecipient(contacts, recipient) === null,
          feePaidCents,
        }),
      );

    await sendToAll(
      recipients,
      (recipient) =>
        sendRegistrationConfirmationEmail(
          recipient.email,
          {
            ...details(recipient.locale),
            recipientName: recipient.name,
            entries: entriesFor(recipient),
          },
          recipient.locale,
        ),
      `confirmation email(s) for ${label.toLowerCase()}`,
    );
  } catch (err) {
    console.error(
      `${label}: confirmation email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
