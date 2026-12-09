import { supabaseAdmin } from "@/services/supabase/admin";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import {
  sendPayoutFailedEmail,
  sendPayoutProcessedEmail,
} from "@/services/email/email";
import { describePayoutFailure } from "./failure-reason";
import { sendToAll } from "@/services/email/recipients";
import { loadOrganizationRecipients } from "./recipients";
import { afterResponse } from "@/lib/http/after-response";

export interface SettlePayoutInput {
  payoutId: string;
  chipSendInstructionId: number | null;
  paid: boolean;
  amountCents?: number | null;
  receiptUrl?: string | null;
  failureReason?: string | null;
}

export interface SettlePayoutResult {
  error: { code?: string; message: string } | null;
  settled: boolean;
}

type SettlePayoutRpcResult = {
  already_processed: boolean;
  over_payout?: boolean;
  paid_after_failed?: boolean;
};

export async function settlePayout(
  input: SettlePayoutInput,
): Promise<SettlePayoutResult> {
  const { data, error } = await supabaseAdmin.rpc("settle_payout", {
    p_payout_id: input.payoutId,
    p_chip_send_instruction_id: input.chipSendInstructionId,
    p_paid: input.paid,
    p_amount_cents: input.amountCents ?? null,
    p_receipt_url: input.receiptUrl ?? null,
    p_failure_reason: input.failureReason ?? null,
  });

  if (error) {
    return { error: { code: error.code, message: error.message }, settled: false };
  }

  const result = data as SettlePayoutRpcResult;

  if (result.paid_after_failed) {
    console.error(
      `Payout ${input.payoutId}: CHIP reports the transfer complete, but the payout was already marked failed. Money may have left with no ledger row.`,
    );
  }
  if (result.already_processed) {
    console.info(`Payout ${input.payoutId}: already settled; nothing to do`);
    return { error: null, settled: false };
  }

  console.info(
    `Payout ${input.payoutId}: settled as ${input.paid ? "paid" : "failed"}${
      input.chipSendInstructionId !== null ? ` (instruction ${input.chipSendInstructionId})` : ""
    }`,
  );

  if (result.over_payout) {
    console.error(
      `Payout ${input.payoutId}: settled for more than was available. Booked anyway because the money has left; this tournament may now be overpaid.`,
    );
  }

  afterResponse(async () => {
    try {
      await notifyPayoutSettled(input.payoutId);
    } catch (err) {
      console.error(
        `Payout ${input.payoutId}: settlement email failed`,
        err instanceof Error ? err.message : err,
      );
    }
  });

  return { error: null, settled: true };
}

async function notifyPayoutSettled(payoutId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("payouts")
    .select(
      `id, kind, status, amount_cents, settled_amount_cents, failure_reason,
       chip_receipt_url, organization_id, recipient_organization_id,
       tournament:tournaments(name),
       bank:organization_bank_accounts!bank_account_id(account_number)`,
    )
    .eq("id", payoutId)
    .single();

  if (error || !data) {
    console.error(
      `Payout ${payoutId}: failed to load settlement email data`,
      error?.message,
    );
    return;
  }

  const payout = data;
  const recipients = await loadOrganizationRecipients([
    ...new Set([payout.organization_id, payout.recipient_organization_id]),
  ]);

  const tournamentName = (locale: Locale) =>
    payout.tournament?.name ?? translatorFor(locale)("Emails.tournamentFallback");
  const paid = payout.status === "paid";
  const accountLast4 = payout.bank?.account_number.slice(-4) ?? "";

  await sendToAll(
    recipients,
    (r) =>
      paid
        ? sendPayoutProcessedEmail(r.email, {
            recipientName: r.name,
            tournamentName: tournamentName(r.locale),
            amountCents: payout.settled_amount_cents ?? payout.amount_cents,
            accountLast4,
            receiptUrl: payout.chip_receipt_url,
            early: payout.kind === "early",
          }, r.locale)
        : sendPayoutFailedEmail(r.email, {
            recipientName: r.name,
            tournamentName: tournamentName(r.locale),
            amountCents: payout.amount_cents,
            failureReason: describePayoutFailure(payout.failure_reason, r.locale),
          }, r.locale),
    `payout email(s) for payout ${payoutId}`,
  );
}
