import { sendCancellationReviewEmail } from "@/services/email/email";
import { loadOrgManagerRecipients } from "@/services/reschedules/notify";

export async function notifyCancellationReviewers(
  organizationId: string,
  params: {
    tournamentName: string;
    approved: boolean;
    rejectionReason?: string;
  },
): Promise<void> {
  const recipients = await loadOrgManagerRecipients(organizationId);
  if (!recipients) return;

  const results = await Promise.allSettled(
    recipients.map((r) =>
      sendCancellationReviewEmail(
        r.email,
        { ...params, recipientName: r.name },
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
