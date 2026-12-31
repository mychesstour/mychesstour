import { supabaseAdmin } from "@/services/supabase/admin";
import {
  getPurchase,
  refundPurchase,
  type GatewayPurchase,
  type RefundResult,
} from "@/services/gateway/purchases";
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

function refundedAtGateway(purchase: GatewayPurchase): number | null {
  const { totalCents, refundableCents } = purchase;
  if (totalCents === null || refundableCents === null) return null;
  return totalCents - refundableCents;
}

async function settlePaid(
  checkoutRefundId: number,
  gatewayRefundId: string | null,
  gatewayFeeCents: number | null = null,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("settle_refund", {
    p_checkout_refund_id: checkoutRefundId,
    p_gateway_refund_id: gatewayRefundId,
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

async function reconcileWithGateway(
  checkoutRefundId: number,
  claim: Claim,
): Promise<RefundFireOutcome | null> {
  const purchaseId = claim.original_gateway_transaction_id;
  let purchase: GatewayPurchase;
  try {
    purchase = await getPurchase(purchaseId);
  } catch (err) {
    console.error(
      `Checkout refund ${checkoutRefundId}: couldn't read purchase ${purchaseId} from the gateway; not re-fired`,
      err,
    );
    return "error";
  }

  if (purchase.refund === "processing") {
    console.info(
      `Checkout refund ${checkoutRefundId}: the gateway is still processing the refund; not re-fired`,
    );
    return "processing";
  }

  if (isPartial(claim)) {
    const refunded = refundedAtGateway(purchase);
    const before = claim.already_refunded_cents ?? 0;
    if (refunded === before) return null;
    if (refunded !== before + (claim.refund_amount_cents ?? 0)) {
      console.error(
        `Checkout refund ${checkoutRefundId}: purchase ${purchaseId} has ${refunded ?? "an unknown amount"} refunded at the gateway, ` +
          `expected ${before} before this refund; left for a person to resolve`,
      );
      return "needs_attention";
    }
    const settled = await settlePaid(checkoutRefundId, purchase.lastRefundId);
    if (!settled) return "error";
    console.info(
      `Checkout refund ${checkoutRefundId}: the gateway had already refunded this part of purchase ${purchaseId}; settled from its record`,
    );
    return "reconciled";
  }

  if (purchase.refund === "refunded") {
    if ((purchase.refundableCents ?? 0) > 0) {
      console.error(
        `Checkout refund ${checkoutRefundId}: purchase ${purchaseId} is partly refunded at the gateway ` +
          `(${purchase.refundableCents} still refundable); left for a person to resolve`,
      );
      return "needs_attention";
    }
    const settled = await settlePaid(checkoutRefundId, purchase.lastRefundId);
    if (!settled) return "error";
    console.info(
      `Checkout refund ${checkoutRefundId}: the gateway had already refunded purchase ${purchaseId}; settled from its record`,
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
    const known = await reconcileWithGateway(checkoutRefundId, claim);
    if (known) return known;
  }

  let result: RefundResult;
  try {
    result = await refundPurchase(
      purchaseId,
      isPartial(claim) ? claim.refund_amount_cents : undefined,
    );
  } catch (err) {
    console.error(`Checkout refund ${checkoutRefundId}: the refund call failed; left pending`, err);
    return "error";
  }

  if (result.status === "refunded") {
    const settled = await settlePaid(
      checkoutRefundId,
      result.refundId,
      result.feeCents,
    );
    return settled ? "refunded" : "error";
  }

  if (result.status === "failed") {
    console.error(
      `Checkout refund ${checkoutRefundId}: the gateway reported failure synchronously; left pending`,
    );
    return "failed";
  }

  console.info(
    `Checkout refund ${checkoutRefundId}: the gateway is processing the refund; awaiting its webhook`,
  );
  return "processing";
}
