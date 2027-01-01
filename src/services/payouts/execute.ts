import { supabaseAdmin } from "@/services/supabase/admin";
import { GatewayError } from "@/services/gateway/errors";
import { getPayoutAccount, sendPayout } from "@/services/gateway/payouts";
import { MIN_PAYOUT_CENTS, PAYOUT_FEE_CENTS } from "./constants";
import {
  describeDbError,
  describeSendError as describeError,
  redactDigits,
} from "./send-errors";
import { settlePayout } from "./settle";
import { topUpSendBudget } from "./send-budget";

export type ExecutePayoutResult =
  | "sent"
  | "paid"
  | "failed"
  | "awaiting_budget"
  | "blocked"
  | "skipped"
  | "error";

interface PayoutRow {
  id: string;
  tournament_id: string;
  recipient_org_id: string;
  amount_cents: number;
  status: string;
  processed_at: string | null;
  gateway_payout_id: number | null;
  tournament: { name: string | null } | null;
  recipient: { email: string | null } | null;
  bank: {
    is_active: boolean;
    status: string;
    gateway_bank_account_id: number | null;
  } | null;
}

async function releaseClaim(payoutId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("payouts")
    .update({ status: "pending" })
    .eq("id", payoutId)
    .eq("status", "processing")
    .is("gateway_payout_id", null)
    .is("processed_at", null);
  if (error) {
    console.error(
      `Payout ${payoutId}: failed to release its send claim; left processing until a re-run`,
      describeDbError(error),
    );
  }
}

async function failPayout(
  payoutId: string,
  reason: string,
  { instructionId = null, detail }: { instructionId?: number | null; detail?: string } = {},
): Promise<ExecutePayoutResult> {
  const context = [
    instructionId !== null ? `instruction ${instructionId}` : null,
    detail,
  ]
    .filter(Boolean)
    .join("; ");
  console.error(
    `Payout ${payoutId}: failed (${reason})${context ? `; ${context}` : ""}`,
  );

  const { error } = await settlePayout({
    payoutId,
    gatewayPayoutId: instructionId,
    paid: false,
    failureReason: reason,
  });
  if (error) {
    console.error(
      `Payout ${payoutId}: settle_payout failed while marking it failed; left pending`,
      describeDbError(error),
    );
    return "error";
  }
  return "failed";
}

async function awaitBudget(
  payoutId: string,
  short: string[] | undefined,
): Promise<ExecutePayoutResult> {
  if (short) short.push(payoutId);
  else await topUpSendBudget([payoutId], { includeParked: true });
  return "awaiting_budget";
}

export async function executePayout(
  payoutId: string,
  { short }: { short?: string[] } = {},
): Promise<ExecutePayoutResult> {
  try {
    return await execute(payoutId, short);
  } catch (err) {
    console.error(
      `Payout ${payoutId}: unexpected error during execution`,
      describeError(err),
    );
    return "error";
  }
}

async function execute(
  payoutId: string,
  short: string[] | undefined,
): Promise<ExecutePayoutResult> {
  const { data, error } = await supabaseAdmin
    .from("payouts")
    .select(
      `id, tournament_id, recipient_org_id, amount_cents, status, processed_at, gateway_payout_id,
       tournament:tournaments(name),
       recipient:organizations!payouts_recipient_org_id_fkey(email),
       bank:organization_bank_accounts!payouts_recipient_org_bank_acc_id_recipient_org_id_fkey(is_active, status, gateway_bank_account_id)`,
    )
    .eq("id", payoutId)
    .maybeSingle();

  if (error) {
    console.error(`Payout ${payoutId}: failed to load`, describeDbError(error));
    return "error";
  }

  const payout = data;
  if (!payout) {
    console.warn(`Payout ${payoutId}: not found; not executed`);
    return "skipped";
  }

  const claimed =
    payout.status === "processing" && payout.gateway_payout_id === null;
  if (
    payout.processed_at ||
    (payout.status !== "pending" && !claimed)
  ) {
    console.info(
      `Payout ${payoutId}: skipped (status ${payout.status}${payout.processed_at ? ", already settled" : ""})`,
    );
    return "skipped";
  }

  if (claimed) {
    const gatewayBankAccountId = payout.bank?.gateway_bank_account_id;
    const recipientEmail = payout.recipient?.email;
    if (!gatewayBankAccountId || !recipientEmail) {
      console.error(
        `Payout ${payoutId}: claimed for sending but its bank account or email is gone; left processing`,
      );
      return "error";
    }
    console.info(`Payout ${payoutId}: resuming an earlier send`);
    return send(
      payout,
      gatewayBankAccountId,
      recipientEmail,
      payout.amount_cents,
      short,
    );
  }

  const { data: blocked, error: blockError } = await supabaseAdmin.rpc(
    "tournament_payout_block_reason",
    { p_tournament_id: payout.tournament_id },
  );
  if (blockError) {
    console.error(`Payout ${payoutId}: failed to check blocks`, describeDbError(blockError));
    return "error";
  }
  if (blocked === "tournament_cancelled") {
    return failPayout(payoutId, "tournament_cancelled");
  }
  if (blocked) {
    console.info(`Payout ${payoutId}: blocked (${String(blocked)}); left pending`);
    return "blocked";
  }

  const { data: problem, error: problemError } = await supabaseAdmin.rpc(
    "payout_recipient_problem",
    { p_org_id: payout.recipient_org_id },
  );
  if (problemError) {
    console.error(
      `Payout ${payoutId}: failed to check the recipient`,
      describeDbError(problemError),
    );
    return "error";
  }
  if (problem && problem !== "bank_account_not_verified") {
    console.info(
      `Payout ${payoutId}: recipient ${payout.recipient_org_id} cannot be paid (${String(problem)}); left pending`,
    );
    return "blocked";
  }

  const bank = payout.bank;
  if (
    !bank ||
    !bank.is_active ||
    bank.status !== "verified" ||
    bank.gateway_bank_account_id === null
  ) {
    return failPayout(payoutId, "bank_account_not_verified", {
      detail: !bank
        ? "no bank account on the payout"
        : `bank account active=${bank.is_active}, status=${bank.status}, gateway id ${bank.gateway_bank_account_id ?? "none"}`,
    });
  }

  const { data: available, error: availableError } = await supabaseAdmin.rpc(
    "available_payout_cents",
    { p_tournament_id: payout.tournament_id, p_exclude_payout_id: payoutId },
  );
  if (availableError || typeof available !== "number") {
    console.error(
      `Payout ${payoutId}: failed to read available balance`,
      availableError ? describeDbError(availableError) : `got ${String(available)}`,
    );
    return "error";
  }

  const amountCents = Math.min(payout.amount_cents, available);
  if (amountCents < MIN_PAYOUT_CENTS) {
    return failPayout(payoutId, "insufficient_available_balance", {
      detail: `requested ${payout.amount_cents} cents, ${available} available, minimum ${MIN_PAYOUT_CENTS}`,
    });
  }

  if (amountCents !== payout.amount_cents) {
    console.info(
      `Payout ${payoutId}: amount reduced from ${payout.amount_cents} to ${amountCents} cents to fit what is available`,
    );
    const { error: clampError } = await supabaseAdmin
      .from("payouts")
      .update({ amount_cents: amountCents })
      .eq("id", payoutId)
      .is("processed_at", null);
    if (clampError) {
      console.error(`Payout ${payoutId}: failed to clamp amount`, describeDbError(clampError));
      return "error";
    }
  }

  const recipientEmail = payout.recipient?.email;
  if (!recipientEmail) {
    console.error(`Payout ${payoutId}: recipient organization has no email; left pending`);
    return "error";
  }

  let account;
  try {
    account = await getPayoutAccount();
  } catch (err) {
    console.error(
      `Payout ${payoutId}: could not read the payout balance; left pending`,
      describeError(err),
    );
    return "error";
  }
  if (!account) {
    console.error(`Payout ${payoutId}: no MYR payout account; left pending`);
    return "error";
  }
  const { balanceCents } = account;
  const neededCents = amountCents + PAYOUT_FEE_CENTS;
  if (balanceCents < neededCents) {
    console.warn(
      `Payout ${payoutId}: payout balance ${balanceCents} cents is below the ${amountCents} cents payout plus ${PAYOUT_FEE_CENTS} cents fee`,
    );
    return awaitBudget(payoutId, short);
  }

  const { data: claimRefusal, error: claimError } = await supabaseAdmin.rpc(
    "claim_payout_send",
    { p_payout_id: payoutId },
  );
  if (claimError) {
    console.error(`Payout ${payoutId}: failed to claim for sending`, describeDbError(claimError));
    return "error";
  }
  if (claimRefusal === "tournament_cancelled") {
    return failPayout(payoutId, "tournament_cancelled");
  }
  if (claimRefusal === "not_claimable") {
    console.info(`Payout ${payoutId}: skipped (another run claimed or settled it first)`);
    return "skipped";
  }
  if (claimRefusal) {
    console.info(`Payout ${payoutId}: blocked (${String(claimRefusal)}) at claim; left pending`);
    return "blocked";
  }

  return send(
    payout,
    bank.gateway_bank_account_id,
    recipientEmail,
    amountCents,
    short,
  );
}

async function send(
  payout: PayoutRow,
  gatewayBankAccountId: number,
  recipientEmail: string,
  amountCents: number,
  short: string[] | undefined,
): Promise<ExecutePayoutResult> {
  const payoutId = payout.id;
  let sent;
  try {
    sent = await sendPayout({
      reference: payoutId,
      bankAccountId: gatewayBankAccountId,
      amountCents,
      email: recipientEmail,
      description: `MY Chess Tour - ${payout.tournament?.name ?? "tournament payout"}`,
    });
  } catch (err) {
    if (err instanceof GatewayError) {
      if (err.kind === "insufficient_balance") {
        console.warn(
          `Payout ${payoutId}: the gateway refused the send for insufficient balance`,
          describeError(err),
        );
        await releaseClaim(payoutId);
        return awaitBudget(payoutId, short);
      }
      if (err.kind === "refused") {
        return failPayout(
          payoutId,
          `gateway_${err.status}: ${redactDigits(err.body)}`.slice(0, 500),
        );
      }
      if (err.kind === "not_sent") {
        console.error(`Payout ${payoutId}: the gateway refused the send; left pending`, describeError(err));
        await releaseClaim(payoutId);
        return "error";
      }
    }
    console.error(
      `Payout ${payoutId}: the send may not have gone through; left processing until a re-run confirms it`,
      describeError(err),
    );
    return "error";
  }

  const { error: persistError } = await supabaseAdmin
    .from("payouts")
    .update({ gateway_payout_id: sent.id, status: "processing" })
    .eq("id", payoutId)
    .is("processed_at", null);
  if (persistError) {
    console.error(
      `Payout ${payoutId}: failed to persist instruction ${sent.id}`,
      describeDbError(persistError),
    );
  }

  if (sent.outcome === "pending") {
    console.info(
      `Payout ${payoutId}: sent as instruction ${sent.id} (state ${sent.rawStatus}); waiting for the webhook`,
    );
    return "sent";
  }

  if (sent.outcome === "failed") {
    return failPayout(payoutId, sent.failureReason, {
      instructionId: sent.id,
    });
  }

  const { error: settleError } = await settlePayout({
    payoutId,
    gatewayPayoutId: sent.id,
    paid: true,
    amountCents: sent.amountCents ?? amountCents,
    receiptUrl: sent.receiptUrl,
  });
  if (settleError) {
    console.error(
      `Payout ${payoutId}: instruction ${sent.id} completed but settle_payout failed`,
      describeDbError(settleError),
    );
    return "sent";
  }
  console.info(`Payout ${payoutId}: paid as instruction ${sent.id}`);
  return "paid";
}
