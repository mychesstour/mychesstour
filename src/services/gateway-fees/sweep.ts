import { supabaseAdmin } from "@/services/supabase/admin";
import { chipFeeCents, getChipPurchase } from "@/services/chip/chip";
import type { ChipSendLimit } from "@/services/chip/interfaces/send-limit";
import {
  recordGatewayFee,
  verificationPriceCents,
  type GatewayFeeResult,
  type GatewayFeeSource,
} from "./record";
import { listTransfersSince, transferFeeCents } from "./transfers";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const ASK_AGAIN_AFTER_MS = 20 * HOUR_MS;
const BELIEVE_ZERO_AFTER_DAYS = 7;
const GIVE_UP_AFTER_DAYS = 30;

const BUDGET_MS = 40_000;
const CONCURRENCY = 5;
const PAGE_SIZE = 100;

const PENDING_COLUMNS =
  "checkout_attempt_id, checkout_refund_id, payout_id, organization_bank_account_id, gateway_bank_account_id, last_answer_cents, created_at, checkout_attempts(chip_purchase_id), payouts(chip_send_instruction_id, amount_cents, sent_at, processed_at, created_at)";

export interface GatewayFeeSweepStats extends Record<GatewayFeeResult, number> {
  checked: number;
  overdue: number;
  more: boolean;
}

interface Answer {
  source: GatewayFeeSource;
  feeCents: number | null;
  final: boolean;
}

async function loadDue(now: number) {
  const { data, error } = await supabaseAdmin
    .from("pending_gateway_fees")
    .select(PENDING_COLUMNS)
    .gte(
      "created_at",
      new Date(now - GIVE_UP_AFTER_DAYS * DAY_MS).toISOString(),
    )
    .or(
      `last_asked_at.is.null,last_asked_at.lt.${new Date(now - ASK_AGAIN_AFTER_MS).toISOString()}`,
    )
    .order("last_asked_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true })
    .limit(PAGE_SIZE);
  if (error) {
    throw new Error(
      `failed to load the pending gateway fees: ${error.message}`,
      {
        cause: error,
      },
    );
  }
  return data ?? [];
}

type PendingFee = Awaited<ReturnType<typeof loadDue>>[number];

async function countOverdue(now: number): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("pending_gateway_fees")
    .select("id", { count: "exact", head: true })
    .lt(
      "created_at",
      new Date(now - GIVE_UP_AFTER_DAYS * DAY_MS).toISOString(),
    );
  if (error) {
    throw new Error(
      `failed to count the overdue gateway fees: ${error.message}`,
      {
        cause: error,
      },
    );
  }
  return count ?? 0;
}

function once<T>(read: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= read());
}

async function ask(
  row: PendingFee,
  now: number,
  transfers: () => Promise<ChipSendLimit[]>,
  verificationPrice: () => Promise<number | null>,
): Promise<Answer> {
  const settledLongAgo =
    now - Date.parse(row.created_at) >= BELIEVE_ZERO_AFTER_DAYS * DAY_MS;

  if (row.checkout_attempt_id !== null) {
    const purchaseId = row.checkout_attempts?.chip_purchase_id;
    return {
      source: { checkoutAttemptId: row.checkout_attempt_id },
      feeCents: purchaseId
        ? chipFeeCents((await getChipPurchase(purchaseId)).payment)
        : null,
      final: settledLongAgo,
    };
  }
  if (row.checkout_refund_id !== null) {
    return {
      source: { checkoutRefundId: row.checkout_refund_id },
      feeCents: row.last_answer_cents,
      final: settledLongAgo,
    };
  }
  if (row.payout_id !== null) {
    const payout = row.payouts;
    return {
      source: { payoutId: row.payout_id },
      feeCents:
        payout?.processed_at == null
          ? null
          : transferFeeCents(
              {
                instructionId: payout.chip_send_instruction_id,
                amountCents: payout.amount_cents,
                sentAt: payout.sent_at ?? payout.created_at,
                processedAt: payout.processed_at,
              },
              await transfers(),
            ),
      final: true,
    };
  }
  return {
    source: {
      bankAccountId: row.organization_bank_account_id as string,
      gatewayBankAccountId: row.gateway_bank_account_id as number,
    },
    feeCents: await verificationPrice(),
    final: true,
  };
}

function oldestSent(rows: PendingFee[]): number {
  return Math.min(
    ...rows.flatMap(({ payouts }) =>
      payouts
        ? [Date.parse(payouts.sent_at ?? payouts.created_at) - HOUR_MS]
        : [],
    ),
  );
}

export async function sweepMissingGatewayFees({
  budgetMs = BUDGET_MS,
  now = Date.now,
}: {
  budgetMs?: number;
  now?: () => number;
} = {}): Promise<GatewayFeeSweepStats> {
  const start = now();
  const rows = await loadDue(start);
  const stats: GatewayFeeSweepStats = {
    checked: 0,
    booked: 0,
    already_booked: 0,
    no_fee: 0,
    pending: 0,
    error: 0,
    overdue: 0,
    more: false,
  };
  const transfers = once(() => listTransfersSince(oldestSent(rows)));
  const verificationPrice = once(verificationPriceCents);

  const settle = async (row: PendingFee): Promise<GatewayFeeResult> => {
    try {
      const answer = await ask(row, start, transfers, verificationPrice);
      return await recordGatewayFee(answer.source, answer.feeCents, {
        final: answer.final,
      });
    } catch (err) {
      console.error(
        "Gateway fees: CHIP couldn't be asked; tried again on the next run",
        err instanceof Error ? err.message : err,
      );
      return "error";
    }
  };

  let outOfTime = false;
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    if (now() - start >= budgetMs) {
      outOfTime = true;
      break;
    }
    for (const result of await Promise.all(
      rows.slice(i, i + CONCURRENCY).map(settle),
    )) {
      stats.checked++;
      stats[result]++;
    }
  }
  stats.more =
    (outOfTime || rows.length === PAGE_SIZE) && stats.error < stats.checked;

  stats.overdue = await countOverdue(start);
  if (stats.overdue > 0) {
    console.error(
      `Gateway fees: ${stats.overdue} still unknown after ${GIVE_UP_AFTER_DAYS} days; see pending_gateway_fees`,
    );
  }
  return stats;
}
