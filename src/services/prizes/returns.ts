import { supabaseAdmin } from "@/services/supabase/admin";
import {
  chipRefundOutcome,
  getChipPurchase,
  refundChipPurchase,
} from "@/services/chip/chip";
import { isPendingRefund } from "@/services/chip/interfaces/refund-response";
import type { PurchasesResponse } from "@/services/chip/interfaces/purchases-response";
import { sendPrizeReturnedEmail } from "@/services/email/email";
import { recipientLocale } from "@/services/email/recipients";
import { describePaymentMethod } from "@/services/chip/payment-method-label";
import { translatorFor } from "@/i18n/translator";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";
import { afterResponse } from "@/lib/http/after-response";
import { formatRinggit } from "@/services/payouts/format";
import { PayoutPassError } from "@/services/payouts/sweep";
import { notifyAdminsOfPrizes } from "./notify";

const PRIZE_RETURN_GRACE_INTERVAL = "1 minute";

const PRIZE_RETURN_SWEEP_PAGE_SIZE = 100;

const PRIZE_RETURN_CONCURRENCY = 5;

type PrizeReturnReason = "tournament_cancelled" | "not_awarded";

export interface QueuedPrizeReturn {
  tournamentId: string;
  reason: PrizeReturnReason | null;
  queued: number;
  totalCents: number;
}

interface QueueResult {
  reason: PrizeReturnReason | null;
  queued: { return_id: string; amount_cents: number }[];
  total_cents: number;
}

export async function queuePrizePoolReturn(
  tournamentId: string,
): Promise<QueuedPrizeReturn | { error: { code?: string; message: string } }> {
  const { data, error } = await supabaseAdmin.rpc("queue_prize_pool_return", {
    p_tournament_id: tournamentId,
  });
  if (error) return { error: { code: error.code, message: error.message } };
  const result = data as unknown as QueueResult;
  if (result.total_cents > 0) {
    console.info(
      `Prize pool return: queued ${formatRinggit(result.total_cents)} in ${result.queued.length} share(s) for tournament ${tournamentId} (${result.reason})`,
    );
  }
  return {
    tournamentId,
    reason: result.reason,
    queued: result.queued.length,
    totalCents: result.total_cents,
  };
}

export interface PrizeReturnQueueStats {
  tournaments: number;
  queued: number;
  totalCents: number;
  failed: number;
}

export async function queuePrizePoolReturns(): Promise<PrizeReturnQueueStats> {
  const { data, error } = await supabaseAdmin.rpc(
    "list_prize_pool_return_candidates",
  );
  if (error)
    throw new PayoutPassError("failed to list prize pools to return", error);

  const stats: PrizeReturnQueueStats = {
    tournaments: 0,
    queued: 0,
    totalCents: 0,
    failed: 0,
  };
  for (const tournamentId of (data ?? []) as string[]) {
    const result = await queuePrizePoolReturn(tournamentId);
    if ("error" in result) {
      stats.failed++;
      console.error(
        `Prize pool return: tournament ${tournamentId} failed to queue`,
        result.error.message,
      );
      continue;
    }
    if (result.queued === 0) continue;
    stats.tournaments++;
    stats.queued += result.queued;
    stats.totalCents += result.totalCents;
  }
  return stats;
}

type PrizeReturnFireRefusal =
  | "settled"
  | "in_flight"
  | "no_purchase"
  | "not_found";

export type PrizeReturnFireOutcome =
  | "returned"
  | "processing"
  | "reconciled"
  | "failed"
  | "error"
  | "needs_attention"
  | PrizeReturnFireRefusal;

interface Claim {
  claimed: true;
  chip_purchase_id: string;
  amount_cents: number;
  purchase_total_cents: number;
  already_refunded_cents: number;
}

type ClaimResult = Claim | { claimed: false; reason: PrizeReturnFireRefusal };

export interface SettlePrizeReturnResult {
  newly_settled?: boolean;
  newly_failed?: boolean;
}

export async function settlePrizeReturn(
  returnId: string,
  chipRefundId: string | null,
  paid: boolean,
  paymentMethod: string | null,
): Promise<{ result: SettlePrizeReturnResult | null } | { error: unknown }> {
  const { data, error } = await supabaseAdmin.rpc("settle_prize_return", {
    p_return_id: returnId,
    p_chip_refund_id: chipRefundId,
    p_paid: paid,
    p_payment_method: paymentMethod,
  });
  if (error) return { error };
  const result = data as SettlePrizeReturnResult | null;
  afterResponse(() => notifyPrizeReturnSettlement(returnId, result));
  return { result };
}

async function settlePaid(
  returnId: string,
  chipRefundId: string | null,
  paymentMethod: string | null,
): Promise<boolean> {
  const settled = await settlePrizeReturn(
    returnId,
    chipRefundId,
    true,
    paymentMethod,
  );
  if ("error" in settled) {
    console.error(
      `Prize return ${returnId}: settle_prize_return failed`,
      settled.error,
    );
    return false;
  }
  return true;
}

function refundedAtChip(purchase: PurchasesResponse): number | null {
  const total = purchase.purchase?.total;
  const refundable = purchase.refundable_amount;
  if (typeof total !== "number" || typeof refundable !== "number") return null;
  return total - refundable;
}

function refundPaymentIdOf(purchase: PurchasesResponse): string | null {
  const entry = [...(purchase.status_history ?? [])]
    .reverse()
    .find((h) => h.status === "refunded" && h.related_object?.id);
  return entry?.related_object?.id ?? null;
}

async function reconcileWithChip(
  returnId: string,
  claim: Claim,
): Promise<PrizeReturnFireOutcome | null> {
  let purchase: PurchasesResponse;
  try {
    purchase = await getChipPurchase(claim.chip_purchase_id);
  } catch (err) {
    console.error(
      `Prize return ${returnId}: couldn't read purchase ${claim.chip_purchase_id} from CHIP; not re-fired`,
      err,
    );
    return "error";
  }

  if (purchase.status === "pending_refund") return "processing";

  const refunded = refundedAtChip(purchase);
  if (refunded === claim.already_refunded_cents) return null;
  if (refunded !== claim.already_refunded_cents + claim.amount_cents) {
    console.error(
      `Prize return ${returnId}: purchase ${claim.chip_purchase_id} has ${refunded ?? "an unknown amount"} refunded at CHIP, ` +
        `expected ${claim.already_refunded_cents} before this return; left for a person to resolve`,
    );
    return "needs_attention";
  }
  const settled = await settlePaid(
    returnId,
    refundPaymentIdOf(purchase),
    purchase.transaction_data?.payment_method ?? null,
  );
  return settled ? "reconciled" : "error";
}

export async function firePrizeReturn(
  returnId: string,
  { reconcile = false }: { reconcile?: boolean } = {},
): Promise<PrizeReturnFireOutcome> {
  const { data, error } = await supabaseAdmin.rpc("claim_prize_return_fire", {
    p_return_id: returnId,
    p_min_age: REFUND_STUCK_AFTER_INTERVAL,
  });
  if (error) {
    console.error(
      `Prize return ${returnId}: claim_prize_return_fire failed; not fired`,
      error,
    );
    return "error";
  }
  const claim = data as ClaimResult | null;
  if (!claim?.claimed) {
    const reason = claim?.reason ?? "not_found";
    (reason === "no_purchase" ? console.error : console.info)(
      `Prize return ${returnId}: not fired (${reason})`,
    );
    return reason;
  }

  if (reconcile) {
    const known = await reconcileWithChip(returnId, claim);
    if (known) return known;
  }

  let result;
  try {
    result =
      claim.amount_cents < claim.purchase_total_cents
        ? await refundChipPurchase(claim.chip_purchase_id, {
            amount: claim.amount_cents,
          })
        : await refundChipPurchase(claim.chip_purchase_id);
  } catch (err) {
    console.error(
      `Prize return ${returnId}: CHIP refund call failed; left pending`,
      err,
    );
    return "error";
  }

  if (!isPendingRefund(result)) {
    return (await settlePaid(returnId, result.id, null)) ? "returned" : "error";
  }
  if (chipRefundOutcome(result.status) === "failed") {
    console.error(
      `Prize return ${returnId}: CHIP reported failure synchronously; left pending`,
    );
    return "failed";
  }
  return "processing";
}

export interface PrizeReturnSweepStats {
  fired: number;
  outcomes: Partial<Record<PrizeReturnFireOutcome, number>>;
  more: boolean;
}

export async function sweepUnfiredPrizeReturns({
  deadline,
  now = Date.now,
}: {
  deadline: number;
  now?: () => number;
}): Promise<PrizeReturnSweepStats> {
  const stats: PrizeReturnSweepStats = { fired: 0, outcomes: {}, more: false };
  if (now() >= deadline) {
    stats.more = true;
    return stats;
  }

  const { data, error } = await supabaseAdmin.rpc(
    "list_unfired_prize_returns",
    {
      p_min_age: PRIZE_RETURN_GRACE_INTERVAL,
      p_limit: PRIZE_RETURN_SWEEP_PAGE_SIZE,
    },
  );
  if (error) {
    throw new Error(
      `Prize return sweep: couldn't load unfired returns: ${error.message ?? String(error)}`,
    );
  }
  const returns = (data ?? []) as { return_id: string }[];

  for (let i = 0; i < returns.length; i += PRIZE_RETURN_CONCURRENCY) {
    if (now() >= deadline) {
      stats.more = true;
      return stats;
    }
    const batch = returns.slice(i, i + PRIZE_RETURN_CONCURRENCY);
    const outcomes = await Promise.all(
      batch.map((r) => firePrizeReturn(r.return_id)),
    );
    for (const outcome of outcomes) {
      stats.fired += 1;
      stats.outcomes[outcome] = (stats.outcomes[outcome] ?? 0) + 1;
    }
  }

  stats.more = returns.length === PRIZE_RETURN_SWEEP_PAGE_SIZE;
  return stats;
}

interface ReturnCandidate {
  id: string;
  chip_refund_id: string | null;
  amount_cents: number;
  processed_at: string | null;
  last_fired_at: string | null;
  queued_at: string;
}

function byLatestFire(a: ReturnCandidate, b: ReturnCandidate): number {
  if (a.last_fired_at !== b.last_fired_at) {
    if (!a.last_fired_at) return 1;
    if (!b.last_fired_at) return -1;
    return a.last_fired_at > b.last_fired_at ? -1 : 1;
  }
  return a.queued_at < b.queued_at ? -1 : 1;
}

export async function findPrizeReturnForPurchase(
  purchaseId: string,
  chipRefundId: string | null,
  amountCents: number | null,
): Promise<
  { isPrizeFunding: boolean; returnId: string | null } | { error: unknown }
> {
  const { data: funding, error: fundingError } = await supabaseAdmin
    .from("prize_fundings")
    .select("id")
    .eq("chip_transaction_id", purchaseId)
    .maybeSingle();
  if (fundingError) return { error: fundingError };
  if (!funding) return { isPrizeFunding: false, returnId: null };

  const { data, error } = await supabaseAdmin
    .from("prize_returns")
    .select(
      "id, chip_refund_id, amount_cents, processed_at, last_fired_at, queued_at",
    )
    .eq("prize_funding_id", funding.id);
  if (error) return { error };
  const all = (data ?? []) as ReturnCandidate[];

  if (chipRefundId) {
    const known = all.find((r) => r.chip_refund_id === chipRefundId);
    if (known) return { isPrizeFunding: true, returnId: known.id };
  }
  const open = all.filter((r) => !r.processed_at);
  const sameAmount =
    typeof amountCents === "number"
      ? open.filter((r) => r.amount_cents === amountCents)
      : [];
  const candidates = (sameAmount.length > 0 ? sameAmount : open).sort(
    byLatestFire,
  );
  return { isPrizeFunding: true, returnId: candidates[0]?.id ?? null };
}

export async function notifyPrizeReturnSettlement(
  returnId: string,
  result: SettlePrizeReturnResult | null | undefined,
): Promise<void> {
  const settled = result?.newly_settled === true;
  const failed = result?.newly_failed === true;
  if (!settled && !failed) return;

  try {
    const { data, error } = await supabaseAdmin
      .from("prize_returns")
      .select(
        `amount_cents, reason, tournament_id, manual_reference,
         funding:prize_fundings!prize_funding_id(funder_name, funder_email, payment_method),
         payment:payments!payment_id(payment_method),
         tournament:tournaments!tournament_id(
           name,
           organization:organizations!organization_id(name, creator:users!created_by(locale))
         )`,
      )
      .eq("id", returnId)
      .single();
    if (error || !data) {
      console.error(
        `Prize return ${returnId}: failed to load its email data`,
        error?.message,
      );
      return;
    }

    if (failed) {
      await notifyAdminsOfPrizes(
        data.tournament_id,
        "prize_return_failed",
        data.amount_cents,
        `CHIP couldn't refund ${formatRinggit(data.amount_cents)} to ${data.funding?.funder_name ?? "a funder"}. Retry it, or return it another way and record it, on the Prize returns page.`,
      );
      return;
    }

    const email = data.funding?.funder_email;
    if (!email) {
      console.error(
        `Prize return ${returnId}: no funder address for the returned email`,
      );
      return;
    }
    const locale = recipientLocale(
      data.tournament?.organization?.creator?.locale,
    );
    const t = translatorFor(locale);
    await sendPrizeReturnedEmail(
      email,
      {
        funderName: data.funding?.funder_name ?? "",
        organizerName:
          data.tournament?.organization?.name ?? t("Emails.organizerFallback"),
        tournamentName: data.tournament?.name ?? t("Emails.tournamentFallback"),
        amountCents: data.amount_cents,
        reason: data.reason,
        paymentMethod: data.manual_reference
          ? null
          : describePaymentMethod(
              data.payment?.payment_method ?? data.funding?.payment_method,
              locale,
            ),
      },
      locale,
    );
  } catch (err) {
    console.error(
      `Prize return ${returnId}: settlement email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export interface PrizeReturnRow {
  return_id: string;
  tournament_id: string;
  tournament_name: string;
  funder_name: string;
  funder_email: string;
  amount_cents: number;
  reason: PrizeReturnReason;
  queued_at: string;
  last_fired_at: string | null;
  failed_at: string | null;
  processed_at: string | null;
  manual_reference: string | null;
  chip_purchase_id: string | null;
  fire_due: boolean;
}

export async function loadPrizeReturns(): Promise<
  { data: PrizeReturnRow[]; error: null } | { data: null; error: unknown }
> {
  const { data, error } = await supabaseAdmin.rpc("list_prize_returns", {
    p_min_age: REFUND_STUCK_AFTER_INTERVAL,
  });
  if (error) return { data: null, error };
  return { data: (data ?? []) as PrizeReturnRow[], error: null };
}
