import { supabaseAdmin } from "@/services/supabase/admin";
import { getChipSendAccounts } from "@/services/chip/send";
import { sendAdminPayoutAlertEmail } from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import { formatRinggit } from "@/services/payouts/format";
import {
  CHIP_SEND_FEE_CENTS,
  LOW_BALANCE_VERIFICATIONS,
} from "@/services/payouts/constants";

const DEFAULT_VERIFICATION_FEE_CENTS = 100;

export interface BalanceCheckStats {
  balance_cents: number;
  threshold_cents: number;
  low: boolean;
}

async function sumWaitingPayouts(): Promise<{ count: number; cents: number }> {
  const { data, error } = await supabaseAdmin
    .from("payouts")
    .select("amount_cents")
    .eq("status", "pending")
    .is("processed_at", null);
  if (error) {
    throw new Error(`failed to load waiting payouts: ${error.message}`, {
      cause: error,
    });
  }
  const rows = (data ?? []) as { amount_cents: number }[];
  return {
    count: rows.length,
    cents: rows.reduce((sum, r) => sum + r.amount_cents, 0),
  };
}

export async function checkChipSendBalance(): Promise<BalanceCheckStats> {
  const accounts = await getChipSendAccounts();
  const account = accounts.results.find((a) => a.currency === "MYR");
  if (!account) throw new Error("no MYR CHIP Send account");

  const balanceCents = Math.round(account.current_balance * 100);
  const verificationFeeCents =
    account.account_verification_fee_type === "flat"
      ? Math.round(account.account_verification_fee * 100)
      : DEFAULT_VERIFICATION_FEE_CENTS;
  const payouts = await sumWaitingPayouts();
  const verificationsCents = verificationFeeCents * LOW_BALANCE_VERIFICATIONS;
  const waitingCount = payouts.count;
  const waitingCents = payouts.cents + waitingCount * CHIP_SEND_FEE_CENTS;
  const thresholdCents = verificationsCents + waitingCents;
  const low = balanceCents < thresholdCents;

  if (low) {
    console.warn(
      `CHIP Send balance ${balanceCents} cents is below the ${thresholdCents} cents needed`,
    );
    await alertAdmins({
      alert: "send_balance_low",
      amountCents: balanceCents,
      detail: `Needed: ${formatRinggit(thresholdCents)}, for the next ${LOW_BALANCE_VERIFICATIONS} bank account verifications (${formatRinggit(verificationsCents)}) and ${waitingCount} payout(s) waiting to go out (${formatRinggit(waitingCents)}, fees included).`,
    });
  }
  return { balance_cents: balanceCents, threshold_cents: thresholdCents, low };
}

export async function alertVerificationRefusedForBalance(
  bankAccountId: string,
): Promise<void> {
  const { data } = await supabaseAdmin
    .from("organization_bank_accounts")
    .select("organization:organizations!organization_id(name)")
    .eq("id", bankAccountId)
    .maybeSingle();
  await alertAdmins({
    alert: "send_balance_empty",
    organizationName: data?.organization?.name ?? undefined,
    detail: `Bank account ${bankAccountId}.`,
  });
}

export async function alertBudgetRequested(params: {
  payouts: number;
  totalCents: number;
  balanceCents: number;
  requestCents: number;
  capped: boolean;
}): Promise<void> {
  await alertAdmins({
    alert: "awaiting_budget",
    amountCents: params.requestCents,
    detail: [
      `${params.payouts} payout(s) are waiting: ${formatRinggit(params.totalCents)} with fees. The CHIP Send balance is ${formatRinggit(params.balanceCents)}.`,
      params.capped
        ? "CHIP can't move the full amount yet, so the rest is requested on a later run."
        : null,
      "CHIP has emailed the approvers, who must approve it before its 12:00 PM (MYT) cut-off.",
    ]
      .filter(Boolean)
      .join(" "),
  });
}

async function alertAdmins(params: {
  alert: "awaiting_budget" | "send_balance_low" | "send_balance_empty";
  organizationName?: string;
  amountCents?: number;
  detail: string;
}): Promise<void> {
  try {
    const recipients = await loadPlatformAdminRecipients(
      "platform.payout.read",
    );
    if (recipients.size === 0) {
      console.error(`No platform admins to alert (${params.alert})`);
      return;
    }
    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          ...params,
          recipientName: r.name,
          path: "/admin/payouts",
        }),
      `admin ${params.alert} alert(s)`,
    );
  } catch (err) {
    console.error(
      `Failed to alert admins (${params.alert})`,
      err instanceof Error ? err.message : err,
    );
  }
}
