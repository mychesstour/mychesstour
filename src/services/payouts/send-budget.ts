import { supabaseAdmin } from "@/services/supabase/admin";
import {
  getChipSendAccounts,
  getChipSendLimit,
  increaseChipSendLimit,
} from "@/services/chip/send";
import { afterResponse } from "@/lib/http/after-response";
import { alertBudgetRequested } from "./balance";
import { CHIP_SEND_FEE_CENTS } from "./constants";
import { describeDbError, describeSendError } from "./send-errors";

interface SendBudgetRequest {
  id: number;
  gateway_budget_request_id: number;
}

export interface TopUpResult {
  short: number;
  outcome: "none" | "waiting" | "requested" | "unknown";
  requested_cents: number | null;
}

interface ShortPayout {
  id: string;
  amount_cents: number;
  send_budget_request_id: number | null;
}

const OPEN = "id, gateway_budget_request_id";

async function pendingRequest(): Promise<
  { ok: true; request: SendBudgetRequest | null } | { ok: false }
> {
  const { data, error } = await supabaseAdmin
    .from("send_budget_requests")
    .select(OPEN)
    .is("approved_at", null)
    .is("expired_at", null)
    .maybeSingle();
  if (error) {
    console.error(
      "Send budget: could not read the pending request",
      describeDbError(error),
    );
    return { ok: false };
  }
  return { ok: true, request: data };
}

async function recordOutcome(
  request: SendBudgetRequest,
  status: string,
  expiryReason: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  const outcome =
    status === "expired"
      ? { expired_at: now, expiry_reason: expiryReason }
      : { approved_at: now };
  const { error } = await supabaseAdmin
    .from("send_budget_requests")
    .update(outcome)
    .eq("id", request.id)
    .is("approved_at", null)
    .is("expired_at", null);
  if (error) {
    console.error(
      `Send budget: could not record that send limit ${request.gateway_budget_request_id} is ${status}`,
      describeDbError(error),
    );
  }
}

async function loadShortPayouts(
  payoutIds: string[],
  includeParked: boolean,
): Promise<ShortPayout[]> {
  const { data, error } = await supabaseAdmin
    .from("payouts")
    .select("id, amount_cents, send_budget_request_id")
    .eq("status", "pending")
    .is("processed_at", null);
  if (error) {
    throw new Error(`failed to load the payouts to top up for: ${error.message}`, {
      cause: error,
    });
  }
  const ids = new Set(payoutIds);
  return (data ?? []).filter(
    (p) =>
      ids.has(p.id) || (includeParked && p.send_budget_request_id !== null),
  );
}

async function pointAt(
  request: SendBudgetRequest,
  payouts: ShortPayout[],
): Promise<void> {
  const ids = payouts
    .filter((p) => p.send_budget_request_id !== request.id)
    .map((p) => p.id);
  if (ids.length === 0) return;
  const { error } = await supabaseAdmin
    .from("payouts")
    .update({ send_budget_request_id: request.id })
    .in("id", ids)
    .eq("status", "pending")
    .is("processed_at", null);
  if (error) {
    console.error(
      `Send budget: failed to point ${ids.length} payout(s) at request ${request.id}`,
      describeDbError(error),
    );
  }
}

async function stillPending(request: SendBudgetRequest): Promise<boolean> {
  try {
    const limit = await getChipSendLimit(request.gateway_budget_request_id);
    if (limit.status === "pending") {
      console.warn(
        `Send budget: send limit ${limit.id} is still waiting for approval; payouts left pending`,
      );
      return true;
    }
    console.info(
      `Send budget: send limit ${limit.id} is ${limit.status}${limit.expiry_reason ? ` (${limit.expiry_reason})` : ""}; requesting a new one`,
    );
    await recordOutcome(request, limit.status, limit.expiry_reason);
    return false;
  } catch (err) {
    console.error(
      `Send budget: could not read send limit ${request.gateway_budget_request_id}`,
      describeSendError(err),
    );
    return true;
  }
}

interface TopUpAmount {
  totalCents: number;
  balanceCents: number;
  requestCents: number;
  capped: boolean;
}

async function topUpAmount(payouts: ShortPayout[]): Promise<TopUpAmount> {
  const accounts = await getChipSendAccounts();
  const account = accounts.results.find((a) => a.currency === "MYR");
  if (!account) throw new Error("no MYR CHIP Send account");

  const totalCents = payouts.reduce(
    (sum, p) => sum + p.amount_cents + CHIP_SEND_FEE_CENTS,
    0,
  );
  const balanceCents = Math.round(account.current_balance * 100);
  const movableCents = Math.round(
    account.convertible_balance_from_statement * 100,
  );
  const shortfallCents = totalCents - balanceCents;
  const neededCents = shortfallCents > 0 ? shortfallCents : totalCents;
  const capped = movableCents > 0 && movableCents < neededCents;
  return {
    totalCents,
    balanceCents,
    requestCents: capped ? movableCents : neededCents,
    capped,
  };
}

export async function topUpSendBudget(
  payoutIds: string[],
  { includeParked = false }: { includeParked?: boolean } = {},
): Promise<TopUpResult> {
  const none: TopUpResult = {
    short: 0,
    outcome: "none",
    requested_cents: null,
  };
  if (payoutIds.length === 0) return none;
  const payouts = await loadShortPayouts(payoutIds, includeParked);
  if (payouts.length === 0) return none;

  const result = (
    outcome: TopUpResult["outcome"],
    requestedCents: number | null = null,
  ): TopUpResult => ({
    short: payouts.length,
    outcome,
    requested_cents: requestedCents,
  });

  const pending = await pendingRequest();
  if (!pending.ok) return result("unknown");
  if (pending.request && (await stillPending(pending.request))) {
    await pointAt(pending.request, payouts);
    return result("waiting");
  }

  let amount: TopUpAmount;
  let chipSendLimitId: number;
  try {
    amount = await topUpAmount(payouts);
    chipSendLimitId = (await increaseChipSendLimit(amount.requestCents)).id;
  } catch (err) {
    console.error(
      `Send budget: could not request a top-up for ${payouts.length} payout(s)`,
      describeSendError(err),
    );
    return result("unknown");
  }

  const { data, error } = await supabaseAdmin
    .from("send_budget_requests")
    .insert({
      gateway_budget_request_id: chipSendLimitId,
      amount_cents: amount.requestCents,
    })
    .select(OPEN)
    .single();
  if (error) {
    console.error(
      `Send budget: failed to persist send limit ${chipSendLimitId}`,
      describeDbError(error),
    );
    if (error.code === "23505") {
      const raced = await pendingRequest();
      if (raced.ok && raced.request) {
        await pointAt(raced.request, payouts);
        return result("waiting");
      }
    }
  } else {
    await pointAt(data, payouts);
  }

  console.warn(
    `Send budget: requested send limit ${chipSendLimitId} for ${amount.requestCents} cents (${payouts.length} payout(s), ${amount.totalCents} cents with fees, balance ${amount.balanceCents} cents${amount.capped ? ", capped at what CHIP can move" : ""})`,
  );
  afterResponse(() =>
    alertBudgetRequested({ payouts: payouts.length, ...amount }),
  );
  return result("requested", amount.requestCents);
}
