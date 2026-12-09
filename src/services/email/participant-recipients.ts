import { supabaseAdmin } from "@/services/supabase/admin";
import { addRecipient, type EmailRecipient } from "@/services/email/recipients";
import { translatorFor } from "@/i18n/translator";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/locales";

export interface ParticipantRecipients {
  participant: { first_name: string | null; last_name: string | null };
  participantCanSignIn: boolean;
  recipients: Map<string, EmailRecipient>;
  participantAddresses: Set<string>;
}

interface ParticipantRow {
  id: string;
  email: string | null;
  contact_email: string | null;
  first_name: string | null;
  last_name: string | null;
  account_type: "self" | "managed";
  locale: string;
}

interface GuardianRow {
  dependent_user_id: string;
  guardian: {
    email: string | null;
    first_name: string | null;
    locale: string;
  } | null;
}

export function fullName(
  person: { first_name: string | null; last_name: string | null } | null,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return (
    [person?.first_name, person?.last_name].filter(Boolean).join(" ") ||
    translatorFor(locale)("Emails.yourPlayerFallback")
  );
}

export function nameForRecipient(
  contacts: ParticipantRecipients,
  recipient: EmailRecipient,
): string | null {
  return contacts.participantAddresses.has(recipient.email.toLowerCase())
    ? null
    : fullName(contacts.participant, recipient.locale);
}

function recipientsFor(
  participant: ParticipantRow,
  guardians: GuardianRow[],
): ParticipantRecipients {
  const recipients = new Map<string, EmailRecipient>();
  for (const { guardian } of guardians) {
    addRecipient(
      recipients,
      guardian?.email,
      guardian?.first_name,
      guardian?.locale,
    );
  }

  const participantAddresses = new Set<string>();
  const own =
    participant.account_type === "managed"
      ? participant.contact_email
      : participant.email;
  if (own && !recipients.has(own.toLowerCase())) {
    const ownLocale =
      participant.account_type === "managed"
        ? (guardians.find((g) => g.guardian)?.guardian?.locale ??
          participant.locale)
        : participant.locale;
    addRecipient(recipients, own, participant.first_name, ownLocale);
    participantAddresses.add(own.toLowerCase());
  }

  return {
    participant: {
      first_name: participant.first_name,
      last_name: participant.last_name,
    },
    participantCanSignIn: participant.account_type === "self",
    recipients,
    participantAddresses,
  };
}

export function canActInSettings(
  contacts: ParticipantRecipients,
  recipient: EmailRecipient,
): boolean {
  return (
    contacts.participantCanSignIn &&
    nameForRecipient(contacts, recipient) === null
  );
}

export async function loadParticipantRecipientsFor(
  participantIds: string[],
): Promise<Map<string, ParticipantRecipients> | null> {
  const ids = [...new Set(participantIds)];
  if (ids.length === 0) return new Map();

  const [participants, guardians] = await Promise.all([
    supabaseAdmin
      .from("users")
      .select(
        "id, email, contact_email, first_name, last_name, account_type, locale",
      )
      .in("id", ids),
    supabaseAdmin
      .from("guardianships")
      .select(
        "dependent_user_id, guardian:users!guardian_user_id(email, first_name, locale)",
      )
      .in("dependent_user_id", ids)
      .eq("status", "active"),
  ]);
  if (participants.error || guardians.error) {
    console.error(
      "Failed to load who to email about these players",
      participants.error?.message ?? guardians.error?.message,
    );
    return null;
  }

  const guardiansOf = new Map<string, GuardianRow[]>();
  for (const row of guardians.data ?? []) {
    const list = guardiansOf.get(row.dependent_user_id) ?? [];
    list.push(row);
    guardiansOf.set(row.dependent_user_id, list);
  }

  const result = new Map<string, ParticipantRecipients>();
  for (const participant of (participants.data ?? []) as ParticipantRow[]) {
    result.set(
      participant.id,
      recipientsFor(participant, guardiansOf.get(participant.id) ?? []),
    );
  }
  return result;
}

export async function loadParticipantRecipients(
  participantId: string,
): Promise<ParticipantRecipients | null> {
  const contacts = (await loadParticipantRecipientsFor([participantId]))?.get(
    participantId,
  );
  if (!contacts) {
    console.error(`User ${participantId}: failed to load who to email`);
    return null;
  }
  return contacts;
}
