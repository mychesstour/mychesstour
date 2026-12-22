import { supabaseAdmin } from "@/services/supabase/admin";
import { getChipSendLimit, increaseChipSendLimit } from "@/services/chip/send";
import { describeDbError, describeSendError } from "./send-errors";

export interface SendBudgetRequest {
  id: number;
  chip_send_limit_id: number;
}

export type SendBudget =
  | { state: "waiting"; request: SendBudgetRequest }
  | {
      state: "requested";
      request: SendBudgetRequest | null;
      chipSendLimitId: number;
    }
  | { state: "unknown" };

const OPEN = "id, chip_send_limit_id";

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
      `Send budget: could not record that send limit ${request.chip_send_limit_id} is ${status}`,
      describeDbError(error),
    );
  }
}

export async function requestSendBudget(
  amountCents: number,
  context: string,
): Promise<SendBudget> {
  const pending = await pendingRequest();
  if (!pending.ok) return { state: "unknown" };

  let replaced: SendBudgetRequest | null = null;
  if (pending.request) {
    const request = pending.request;
    try {
      const limit = await getChipSendLimit(request.chip_send_limit_id);
      if (limit.status === "pending") {
        console.warn(
          `${context}: send limit ${limit.id} is still waiting for approval; left pending`,
        );
        return { state: "waiting", request };
      }
      console.info(
        `${context}: send limit ${limit.id} is ${limit.status}${limit.expiry_reason ? ` (${limit.expiry_reason})` : ""}; requesting a new one`,
      );
      await recordOutcome(request, limit.status, limit.expiry_reason);
      replaced = request;
    } catch (err) {
      console.error(
        `${context}: could not read send limit ${request.chip_send_limit_id}`,
        describeSendError(err),
      );
      return { state: "waiting", request };
    }
  }

  let chipSendLimitId: number;
  try {
    chipSendLimitId = (await increaseChipSendLimit(amountCents)).id;
  } catch (err) {
    console.error(
      `${context}: could not request send budget`,
      describeSendError(err),
    );
    return { state: "unknown" };
  }

  const { data, error } = await supabaseAdmin
    .from("send_budget_requests")
    .insert({ chip_send_limit_id: chipSendLimitId, amount_cents: amountCents })
    .select(OPEN)
    .single();
  if (error) {
    console.error(
      `${context}: failed to persist send limit ${chipSendLimitId}`,
      describeDbError(error),
    );
    if (error.code === "23505") {
      const raced = await pendingRequest();
      if (raced.ok && raced.request) {
        return { state: "waiting", request: raced.request };
      }
    }
    return { state: "requested", request: null, chipSendLimitId };
  }
  if (replaced) await moveWaitingPayouts(replaced, data);
  return { state: "requested", request: data, chipSendLimitId };
}

async function moveWaitingPayouts(
  from: SendBudgetRequest,
  to: SendBudgetRequest,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("payouts")
    .update({ send_budget_request_id: to.id })
    .eq("send_budget_request_id", from.id)
    .eq("status", "pending")
    .is("processed_at", null);
  if (error) {
    console.error(
      `Send budget: could not move the payouts waiting on request ${from.id} to ${to.id}`,
      describeDbError(error),
    );
  }
}
