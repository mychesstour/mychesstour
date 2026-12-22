import { supabaseAdmin } from "@/services/supabase/admin";
import { sendAdminPayoutAlertEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "./recipients";

export async function alertLatePaid(
  alert: "payout_paid_after_failed" | "prize_paid_after_failed",
  tournamentId: string,
  amountCents: number | undefined,
  detail: string,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("tournaments")
      .select("name, organizer:organizations!organization_id(name)")
      .eq("id", tournamentId)
      .maybeSingle();
    if (error || !data) {
      console.error(
        `Tournament ${tournamentId}: failed to load late paid alert data`,
        error?.message,
      );
      return;
    }
    const recipients = await loadPlatformAdminRecipients(
      "platform.payment.read",
    );
    if (recipients.size === 0) {
      console.error(
        `Tournament ${tournamentId}: no platform admins to alert (${alert})`,
      );
      return;
    }
    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          alert,
          recipientName: r.name,
          tournamentName: data.name ?? "Unknown tournament",
          organizationName: data.organizer?.name ?? "Unknown organization",
          amountCents,
          detail,
          path:
            alert === "payout_paid_after_failed"
              ? "/admin/payouts"
              : "/admin/prizes",
        }),
      `admin ${alert} alert(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: failed to alert admins of a late paid transfer`,
      err instanceof Error ? err.message : err,
    );
  }
}
