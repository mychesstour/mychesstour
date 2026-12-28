import { translatorFor } from "@/i18n/translator";
import { sendCancellationReviewEmail } from "@/services/email/email";
import { loadOrgManagerRecipients } from "@/services/reschedules/notify";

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
