import { supabaseAdmin } from "@/services/supabase/admin";
import { sendAdminPayoutAlertEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import { afterResponse } from "@/lib/http/after-response";
import { notifyRegistrationConfirmed } from "@/services/registrations/notify";
import { notifyLateRescheduleChoices } from "@/services/reschedules/notify";
import type { CheckoutSettlement } from "@/services/checkout/settle";

export function followUpCheckoutSettlement(
  tournamentId: string,
  purchaseId: string | null,
  result: CheckoutSettlement,
): void {
  const refunded = new Set(result.refund_queued);
  for (const registrationId of result.newly_confirmed) {
    if (refunded.has(registrationId)) continue;
    afterResponse(() => notifyRegistrationConfirmed(registrationId));
  }

  const requestId = result.reschedule_request_id;
  if (requestId && result.reschedule_choice_opened.length > 0) {
    const opened = result.reschedule_choice_opened;
    afterResponse(() => notifyLateRescheduleChoices(requestId, opened));
  }

  if (result.duplicate_payment) {
    afterResponse(() =>
      notifyAdminsOfDuplicatePayment(
        tournamentId,
        result.checkout_attempt_id,
        purchaseId,
        result.duplicate_registration_ids,
      ),
    );
  }
}

async function notifyAdminsOfDuplicatePayment(
  tournamentId: string,
  attemptId: string,
  purchaseId: string | null,
  registrationIds: string[],
): Promise<void> {
  try {
    const [{ data: tournament, error }, { data: lines }] = await Promise.all([
      supabaseAdmin
        .from("tournaments")
        .select("name, organizer:organizations!organization_id(name)")
        .eq("id", tournamentId)
        .maybeSingle(),
      supabaseAdmin
        .from("payments")
        .select("gross_amount_cents")
        .eq("checkout_attempt_id", attemptId)
        .in("registration_id", registrationIds),
    ]);
    if (error || !tournament) {
      console.error(
        `Tournament ${tournamentId}: failed to load duplicate payment alert data`,
        error?.message,
      );
      return;
    }
    const recipients = await loadPlatformAdminRecipients(
      "platform.payment.read",
    );
    if (recipients.size === 0) {
      console.error(
        `Tournament ${tournamentId}: no platform admins to alert (duplicate_payment)`,
      );
      return;
    }
    const amountCents = (lines ?? []).reduce(
      (sum, l) => sum + l.gross_amount_cents,
      0,
    );
    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          alert: "duplicate_payment",
          recipientName: r.name,
          tournamentName: tournament.name ?? "Unknown tournament",
          organizationName:
            tournament.organizer?.name ?? "Unknown organization",
          amountCents,
          detail: `Checkout ${attemptId}${purchaseId ? ` (CHIP purchase ${purchaseId})` : ""} paid for ${registrationIds.length} registration(s) already confirmed on another payment: ${registrationIds.join(", ")}.`,
          path: `/admin/tournaments/${tournamentId}`,
        }),
      `admin duplicate payment alert(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: failed to alert admins of a duplicate payment`,
      err instanceof Error ? err.message : err,
    );
  }
}
