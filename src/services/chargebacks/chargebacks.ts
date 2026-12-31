import { supabaseAdmin } from "@/services/supabase/admin";
import { sendAdminPayoutAlertEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import { afterResponse } from "@/lib/http/after-response";
import { formatRinggit } from "@/services/payouts/format";
import {
  DEFAULT_TIME_ZONE,
  formatInstantDate,
} from "@/lib/tournaments/datetime";
import type { Database } from "@/services/supabase/database.types";

type RecordChargebackResult =
  | {
      recorded: true;
      chargeback_id: number;
      tournament_id: string;
      booked_cents: number;
      organizer_loss_cents: number;
      registration_ids: string[];
      shortfall_cents: number;
    }
  | {
      recorded: false;
      reason: "unknown_purchase" | "already_recorded";
      chargeback_id?: number;
      tournament_id?: string;
    };

type ReverseChargebackResult =
  | {
      recorded: true;
      chargeback_id: number;
      tournament_id: string;
      restored_cents: number;
      refund_by_hand_cents: number;
    }
  | {
      recorded: false;
      reason: "unknown_chargeback" | "already_recorded";
      chargeback_id?: number;
      tournament_id?: string;
    };

export type ChargebackRow =
  Database["public"]["Functions"]["list_chargebacks"]["Returns"][number];

type ChargebackAlert =
  | "chargeback_opened"
  | "chargeback_unmatched"
  | "chargeback_reversed";

export async function recordChargeback(
  gatewayChargebackId: string,
  purchaseId: string,
  amountCents: number,
  paymentMethod: string | null,
): Promise<RecordChargebackResult | { error: unknown }> {
  const { data, error } = await supabaseAdmin.rpc("record_chargeback", {
    p_gateway_chargeback_id: gatewayChargebackId,
    p_gateway_transaction_id: purchaseId,
    p_amount_cents: amountCents,
    p_payment_method: paymentMethod ?? undefined,
  });
  if (error) return { error };
  const result = data as unknown as RecordChargebackResult;

  if (result.recorded) {
    const what = `${result.registration_ids.length} registration(s), ${formatRinggit(result.organizer_loss_cents)} off the organizer's revenue`;
    const shortfall =
      result.shortfall_cents > 0
        ? ` ${formatRinggit(result.shortfall_cents)} has already been paid out beyond what is left: the organizer owes it back.`
        : "";
    afterResponse(() =>
      notifyAdminsOfChargeback(
        result.tournament_id,
        result.booked_cents > 0 ? "chargeback_opened" : "chargeback_unmatched",
        amountCents,
        result.booked_cents > 0
          ? `CHIP payment ${gatewayChargebackId} on purchase ${purchaseId}, booked against ${what}.${shortfall}`
          : `CHIP payment ${gatewayChargebackId} on purchase ${purchaseId}.`,
      ),
    );
  }
  return result;
}

export async function recordChargebackReversal(
  gatewayReversalId: string,
  purchaseId: string,
): Promise<ReverseChargebackResult | { error: unknown }> {
  const { data, error } = await supabaseAdmin.rpc(
    "record_chargeback_reversal",
    {
      p_gateway_reversal_id: gatewayReversalId,
      p_gateway_transaction_id: purchaseId,
    },
  );
  if (error) return { error };
  const result = data as unknown as ReverseChargebackResult;

  if (result.recorded) {
    const byHand =
      result.refund_by_hand_cents > 0
        ? ` The tournament was cancelled, so ${formatRinggit(result.refund_by_hand_cents)} is now owed to the payer: refund it from the CHIP dashboard.`
        : "";
    afterResponse(() =>
      notifyAdminsOfChargeback(
        result.tournament_id,
        "chargeback_reversed",
        result.restored_cents,
        `CHIP payment ${gatewayReversalId} on purchase ${purchaseId}.${byHand}`,
      ),
    );
  }
  return result;
}

export async function loadChargebacks(
  tournamentId?: string,
): Promise<
  { data: ChargebackRow[]; error: null } | { data: null; error: unknown }
> {
  const { data, error } = await supabaseAdmin.rpc(
    "list_chargebacks",
    tournamentId ? { p_tournament_id: tournamentId } : {},
  );
  if (error) return { data: null, error };
  return { data: data ?? [], error: null };
}

export interface ChargebackReminderStats {
  open: number;
  recipients: number;
}

export async function remindAdminsOfOpenChargebacks(): Promise<ChargebackReminderStats> {
  const { data, error } = await loadChargebacks();
  if (error) throw error;
  const open = (data ?? []).filter((c) => c.status === "open");
  if (open.length === 0) return { open: 0, recipients: 0 };

  const recipients = await loadPlatformAdminRecipients(
    "platform.chargeback.read",
  );
  if (recipients.size === 0) {
    throw new Error(
      `No platform admins to remind of ${open.length} open chargeback(s)`,
    );
  }

  for (const chargeback of open) {
    const opened = formatInstantDate(chargeback.opened_at, DEFAULT_TIME_ZONE, {
      withZone: false,
    });
    const unbooked =
      chargeback.booked_cents === 0
        ? " Its amount matched no whole registrations, so correct the ledger by hand before closing it."
        : "";
    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          alert: "chargeback_still_open",
          recipientName: r.name,
          tournamentName: chargeback.tournament_name,
          organizationName:
            chargeback.organization_name ?? "Unknown organization",
          amountCents: chargeback.amount_cents,
          detail: `Open since ${opened}.${unbooked}`,
          path: "/admin/chargebacks",
        }),
      `reminder(s) for open chargeback ${chargeback.id}`,
    );
  }
  return { open: open.length, recipients: recipients.size };
}

async function notifyAdminsOfChargeback(
  tournamentId: string,
  alert: ChargebackAlert,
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
        `Tournament ${tournamentId}: failed to load chargeback alert data`,
        error?.message,
      );
      return;
    }
    const recipients = await loadPlatformAdminRecipients(
      "platform.chargeback.read",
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
          path: "/admin/chargebacks",
        }),
      `admin chargeback alert(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: failed to alert admins of a chargeback`,
      err instanceof Error ? err.message : err,
    );
  }
}
