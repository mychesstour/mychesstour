import { supabaseAdmin } from "@/services/supabase/admin";
import { sendAdminPayoutAlertEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import { afterResponse } from "@/lib/http/after-response";
import { formatRinggit } from "@/services/payouts/format";

type OutOfBandResult =
  | {
      recorded: true;
      tournament_id: string;
      refund_ids: string[];
      registration_ids: string[];
      amount_cents: number;
    }
  | {
      recorded: false;
      reason: "unknown_purchase" | "already_recorded" | "unmatched";
      tournament_id?: string;
      refundable_cents?: number;
    };

export async function recordOutOfBandRefund(
  purchaseId: string,
  gatewayRefundId: string,
  amountCents: number | null,
  gatewayFeeCents: number | null = null,
): Promise<OutOfBandResult | { error: unknown }> {
  const { data, error } = await supabaseAdmin.rpc("record_out_of_band_refund", {
    p_gateway_transaction_id: purchaseId,
    p_gateway_refund_id: gatewayRefundId,
    p_amount_cents: amountCents as number,
    p_gateway_fee_cents: gatewayFeeCents,
  });
  if (error) return { error };
  const result = data as unknown as OutOfBandResult;

  if (result.recorded) {
    afterResponse(() =>
      notifyAdminsOfOutOfBandRefund(
        result.tournament_id,
        "out_of_band_refund",
        result.amount_cents,
        `CHIP refund ${gatewayRefundId} on purchase ${purchaseId}, booked against ${result.registration_ids.length} registration(s).`,
      ),
    );
  } else if (result.reason === "unmatched" && result.tournament_id) {
    const tournamentId = result.tournament_id;
    afterResponse(() =>
      notifyAdminsOfOutOfBandRefund(
        tournamentId,
        "out_of_band_refund_unmatched",
        amountCents ?? 0,
        `CHIP refund ${gatewayRefundId} on purchase ${purchaseId}. The purchase still had ${formatRinggit(result.refundable_cents ?? 0)} left to refund.`,
      ),
    );
  }
  return result;
}

async function notifyAdminsOfOutOfBandRefund(
  tournamentId: string,
  alert: "out_of_band_refund" | "out_of_band_refund_unmatched",
  amountCents: number,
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
        `Tournament ${tournamentId}: failed to load refund alert data`,
        error?.message,
      );
      return;
    }
    const recipients = await loadPlatformAdminRecipients(
      "platform.refund.read",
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
          path: `/admin/tournaments/${tournamentId}`,
        }),
      `admin out-of-band refund alert(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: failed to alert admins of an out-of-band refund`,
      err instanceof Error ? err.message : err,
    );
  }
}
