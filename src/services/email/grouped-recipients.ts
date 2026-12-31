import { addRecipient, type EmailRecipient } from "@/services/email/recipients";
import {
  fullName,
  loadParticipantRecipientsFor,
  nameForRecipient,
  type ParticipantRecipients,
} from "@/services/email/participant-recipients";

interface Payer {
  email: string | null;
  first_name: string | null;
  locale: string;
}

interface Registration<T> {
  id: string;
  player_id: string | null;
  payer: Payer | null | undefined;
  entry: T;
}

interface AddressedEntry {
  playerName: string;
  isRecipient: boolean;
  isPayer: boolean;
}

interface GroupedRecipients<T> {
  recipients: Map<string, EmailRecipient>;
  entriesFor: (recipient: EmailRecipient) => (T & AddressedEntry)[];
}

export async function groupByRecipient<T extends object>(
  registrations: Registration<T>[],
): Promise<GroupedRecipients<T> | null> {
  const contactsByPlayer = await loadParticipantRecipientsFor(
    registrations.flatMap((r) => (r.player_id ? [r.player_id] : [])),
  );
  if (!contactsByPlayer) return null;

  const recipients = new Map<string, EmailRecipient>();
  const told = new Map<
    string,
    { contacts: ParticipantRecipients; isPayer: boolean; entry: T }[]
  >();
  for (const { id, player_id, payer, entry } of registrations) {
    if (!player_id) continue;
    const contacts = contactsByPlayer.get(player_id);
    if (!contacts) {
      console.error(
        `Registration ${id}: failed to load who to email about its player`,
      );
      continue;
    }
    const addresses = new Map(contacts.recipients);
    addRecipient(addresses, payer?.email, payer?.first_name, payer?.locale);
    for (const [address, recipient] of addresses) {
      if (!recipients.has(address)) recipients.set(address, recipient);
      told.set(address, [
        ...(told.get(address) ?? []),
        { contacts, isPayer: address === payer?.email?.toLowerCase(), entry },
      ]);
    }
  }

  return {
    recipients,
    entriesFor: (recipient) =>
      (told.get(recipient.email.toLowerCase()) ?? []).map(
        ({ contacts, isPayer, entry }) => ({
          ...entry,
          playerName: fullName(contacts.participant, recipient.locale),
          isRecipient: nameForRecipient(contacts, recipient) === null,
          isPayer,
        }),
      ),
  };
}
