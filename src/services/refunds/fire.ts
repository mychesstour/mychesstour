import { supabaseAdmin } from "@/services/supabase/admin";
import {
  chipFeeCents,
  chipRefundOutcome,
  getChipPurchase,
  refundChipPurchase,
} from "@/services/chip/chip";
import { isPendingRefund } from "@/services/chip/interfaces/refund-response";
import type { PurchasesResponse } from "@/services/chip/interfaces/purchases-response";
import {
  notifyRefundSettlement,
  type SettleRefundResult,
} from "@/services/refunds/notify";
import { REFUND_STUCK_AFTER_INTERVAL } from "@/lib/refunds/stuck-after";
import { afterResponse } from "@/lib/http/after-response";

type RefundFireRefusal =
  | "settled"
  | "in_flight"
  | "charged_back"
  | "no_purchase"
  | "not_found";

export type RefundFireOutcome =
  | "refunded"
  | "processing"
  | "reconciled"
  | "failed"
  | "error"
  | "needs_attention"
  | RefundFireRefusal;

interface Claim {
  claimed: true;
  original_gateway_transaction_id: string;
  refund_amount_cents?: number;
  purchase_total_cents?: number;
  already_refunded_cents?: number;
}

type ClaimResult = Claim | { claimed: false; reason: RefundFireRefusal };

function isPartial(claim: Claim): boolean {
  return (
    typeof claim.refund_amount_cents === "number" &&
    typeof claim.purchase_total_cents === "number" &&
    claim.refund_amount_cents < claim.purchase_total_cents
  );
}

function refundedAtChip(purchase: PurchasesResponse): number | null {
  const total = purchase.purchase?.total;
  const refundable = purchase.refundable_amount;
  if (typeof total !== "number" || typeof refundable !== "number") return null;
  return total - refundable;
}

async function settlePaid(
  checkoutRefundId: number,
  chipRefundId: string | null,
  gatewayFeeCents: number | null = null,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("settle_refund", {
    p_checkout_refund_id: checkoutRefundId,
    p_gateway_refund_id: chipRefundId,
    p_paid: true,
    p_gateway_fee_cents: gatewayFeeCents,
  });
  if (error) {
    console.error(`Checkout refund ${checkoutRefundId}: settle_refund failed`, error);
    return false;
  }
  afterResponse(() =>
    notifyRefundSettlement(checkoutRefundId, data as SettleRefundResult | null),
  );
  return true;
}

function refundPaymentIdOf(purchase: PurchasesResponse): string | null {
  const entry = [...(purchase.status_history ?? [])]
    .reverse()
    .find((h) => h.status === "refunded" && h.related_object?.id);
  return entry?.related_object?.id ?? null;
}

async function reconcileWithChip(
  checkoutRefundId: number,
  claim: Claim,
): Promise<RefundFireOutcome | null> {
  const purchaseId = claim.original_gateway_transaction_id;
  let purchase: PurchasesResponse;
  try {
    purchase = await getChipPurchase(purchaseId);
  } catch (err) {
    console.error(
      `Checkout refund ${checkoutRefundId}: couldn't read purchase ${purchaseId} from CHIP; not re-fired`,
      err,
    );
    return "error";
  }

  if (purchase.status === "pending_refund") {
    console.info(
      `Checkout refund ${checkoutRefundId}: CHIP is still processing the refund (pending_refund); not re-fired`,
    );
    return "processing";
  }

  if (isPartial(claim)) {
    const refunded = refundedAtChip(purchase);
    const before = claim.already_refunded_cents ?? 0;
    if (refunded === before) return null;
    if (refunded !== before + (claim.refund_amount_cents ?? 0)) {
      console.error(
        `Checkout refund ${checkoutRefundId}: purchase ${purchaseId} has ${refunded ?? "an unknown amount"} refunded at CHIP, ` +
          `expected ${before} before this refund; left for a person to resolve`,
      );
      return "needs_attention";
    }
    const settled = await settlePaid(checkoutRefundId, refundPaymentIdOf(purchase));
    if (!settled) return "error";
    console.info(
      `Checkout refund ${checkoutRefundId}: CHIP had already refunded this part of purchase ${purchaseId}; settled from its record`,
    );
    return "reconciled";
  }

  if (purchase.status === "refunded") {
    if ((purchase.refundable_amount ?? 0) > 0) {
      console.error(
        `Checkout refund ${checkoutRefundId}: purchase ${purchaseId} is partly refunded at CHIP ` +
          `(${purchase.refundable_amount} still refundable); left for a person to resolve`,
      );
      return "needs_attention";
    }
    const settled = await settlePaid(checkoutRefundId, refundPaymentIdOf(purchase));
    if (!settled) return "error";
    console.info(
      `Checkout refund ${checkoutRefundId}: CHIP had already refunded purchase ${purchaseId}; settled from its record`,
    );
    return "reconciled";
  }

  return null;
}

export async function fireRefund(
  checkoutRefundId: number,
  { reconcile = false }: { reconcile?: boolean } = {},
): Promise<RefundFireOutcome> {
  const { data: claimData, error: claimError } = await supabaseAdmin.rpc(
    "claim_refund_fire",
    { p_checkout_refund_id: checkoutRefundId, p_min_age: REFUND_STUCK_AFTER_INTERVAL },
  );
  if (claimError) {
    console.error(`Checkout refund ${checkoutRefundId}: claim_refund_fire failed; not fired`, claimError);
    return "error";
  }
  const claim = claimData as ClaimResult | null;
  if (!claim?.claimed) {
    const reason = claim?.reason ?? "not_found";
    const log = reason === "no_purchase" ? console.error : console.info;
    log(`Checkout refund ${checkoutRefundId}: not fired (${reason})`);
    return reason;
  }
  const purchaseId = claim.original_gateway_transaction_id;

  if (reconcile) {
    const known = await reconcileWithChip(checkoutRefundId, claim);
    if (known) return known;
  }

  let result;
  try {
    result = isPartial(claim)
      ? await refundChipPurchase(purchaseId, {
          amount: claim.refund_amount_cents,
        })
      : await refundChipPurchase(purchaseId);
  } catch (err) {
    console.error(`Checkout refund ${checkoutRefundId}: CHIP refund call failed; left pending`, err);
    return "error";
  }

  if (!isPendingRefund(result)) {
    const settled = await settlePaid(
      checkoutRefundId,
      result.id,
      chipFeeCents(result.payment),
    );
    return settled ? "refunded" : "error";
  }

  if (chipRefundOutcome(result.status) === "failed") {
    console.error(
      `Checkout refund ${checkoutRefundId}: CHIP reported failure synchronously; left pending`,
    );
    return "failed";
  }

  console.info(
    `Checkout refund ${checkoutRefundId}: CHIP returned pending_refund; awaiting payment.refunded webhook`,
  );
  return "processing";
}
