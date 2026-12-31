import { translatorFor } from "@/i18n/translator";
import {
  sendCancellationReviewEmail,
  sendTournamentCancellationEmail,
} from "@/services/email/email";
import { groupByRecipient } from "@/services/email/grouped-recipients";
import { sendToAll } from "@/services/email/recipients";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { loadOrgManagerRecipients } from "@/services/reschedules/notify";
import { supabaseAdmin } from "@/services/supabase/admin";
import type { Enums } from "@/services/supabase/database";

export async function notifyCancellationReviewers(
  organizationId: string,
  {
    closedAtStart,
    ...params
  }: {
    tournamentName: string;
    approved: boolean;
    rejectionReason?: string;
    closedAtStart?: boolean;
  },
): Promise<void> {
  const recipients = await loadOrgManagerRecipients(organizationId);
  if (!recipients) return;

  const results = await Promise.allSettled(
    recipients.map((r) =>
      sendCancellationReviewEmail(
        r.email,
        {
          ...params,
          recipientName: r.name,
          rejectionReason: closedAtStart
            ? translatorFor(r.locale)("Emails.requestClosedAtStart")
            : params.rejectionReason,
        },
        r.locale,
      ),
    ),
  );

  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    console.error(
      `Failed to send ${failed}/${recipients.length} cancellation review email(s) for org ${organizationId}`,
    );
  }
}

const NOTIFIABLE_STATUSES: Enums<"registration_status">[] = [
  "confirmed",
  "pending_payment",
];

export async function notifyCancelledPlayers(
  tournamentId: string,
  tournamentName: string,
): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("registrations")
    .select(
      "id, player_id, payment:payments!current_payment_id(id, ...checkout_attempts!checkout_attempt_id(payer:users!payer_user_id(email, locale, ...players!user_id(first_name))))",
    )
    .eq("tournament_id", tournamentId)
    .in("status", NOTIFIABLE_STATUSES);
  if (error) {
    console.error(
      `Failed to load registrations for cancelled tournament ${tournamentId}:`,
      error,
    );
    return;
  }

  const chargedBack = await loadChargedBackIds([tournamentId]);
  if (chargedBack.error) {
    console.error(
      `Failed to check chargebacks for cancelled tournament ${tournamentId}:`,
      chargedBack.error,
    );
  }

  const grouped = await groupByRecipient(
    data
      .toSorted((a, b) => (a.payment?.id ?? 0) - (b.payment?.id ?? 0))
      .map((registration) => ({
        id: registration.id,
        player_id: registration.player_id,
        payer: registration.payment?.payer,
        entry: { refundDue: !chargedBack.ids.has(registration.id) },
      })),
  );
  if (!grouped) return;

  await sendToAll(
    grouped.recipients,
    (recipient) =>
      sendTournamentCancellationEmail(
        recipient.email,
        {
          recipientName: recipient.name,
          tournamentName,
          entries: grouped.entriesFor(recipient),
        },
        recipient.locale,
      ),
    `cancellation email(s) for tournament ${tournamentId}`,
  );
}
