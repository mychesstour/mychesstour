import { supabaseAdmin } from "@/services/supabase/admin";
import { normalizePublicKey } from "@/services/chip/public-key";
import {
  chipFeeCents,
  chipOutcome,
  chipRefundOutcome,
  isChipRefundEvent,
  chipChargebackEvent,
} from "@/services/chip/chip";
import {
  findCheckoutAttempt,
  settleCheckoutAttempt,
} from "@/services/checkout/settle";
import { followUpCheckoutSettlement } from "@/services/checkout/follow-up";
import { findRefundForPurchase } from "@/services/refunds/correlate";
import {
  recordChargeback,
  recordChargebackReversal,
} from "@/services/chargebacks/chargebacks";
import { recordOutOfBandRefund } from "@/services/refunds/out-of-band";
import {
  notifyRefundSettlement,
  type SettleRefundResult,
} from "@/services/refunds/notify";
import { purgeTournamentPages } from "@/services/tournaments/purge-pages";
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import type { RelatedObject } from "@/services/chip/interfaces/common";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";

// Needs the Node.js runtime for `crypto` and access to the raw request body.
export const runtime = "nodejs";

interface ChipCallbackPayload {
  id?: string;
  reference?: string;
  status?: string;
  event_type?: string;
  // The nested Purchase carries the total CHIP charged (smallest currency unit),
  // used to guard against settling a stale/re-priced purchase.
  purchase?: { total?: number };
  // The instrument the payer used (raw CHIP value, e.g. "fpx_b2c", "visa"),
  // recorded on the payment at settlement.
  transaction_data?: { payment_method?: string };
  related_to?: unknown;
  payment?: { amount?: number; fee_amount?: number } | null;
}

function extractRelatedPurchaseId(relatedTo: unknown): string | null {
  if (relatedTo == null) return null;
  const related = relatedTo as Partial<RelatedObject>;
  if (
    typeof relatedTo === "object" &&
    related.type === "purchase" &&
    typeof related.id === "string" &&
    related.id
  ) {
    return related.id;
  }
  console.warn("CHIP webhook: unrecognised related_to on a refund or chargeback event", {
    relatedTo,
  });
  return null;
}

const ack = () =>
  NextResponse.json({ data: { received: true } }, { status: 200 });

// Handles the three CHIP refund events (payment.refunded / purchase.refund_failure
// / purchase.pending_refund). Correlates the delivery back to a pending refund row
// and settles it via settle_refund. Mirrors the main handler's ack/500 discipline:
// ack (200) so CHIP stops retrying once we've either settled or found nothing to
// correlate; 500 only on a transient DB error so CHIP re-delivers.
async function handleOutOfBandRefund(
  payload: ChipCallbackPayload,
  originalPurchaseId: string,
  gatewayRefundId: string,
): Promise<NextResponse> {
  const result = await recordOutOfBandRefund(
    originalPurchaseId,
    gatewayRefundId,
    payload.payment?.amount ?? null,
    chipFeeCents(payload.payment),
  );
  if ("error" in result) {
    return internalErrorResponse(
      `CHIP webhook: failed to record out-of-band refund ${gatewayRefundId} on purchase ${originalPurchaseId}; asking CHIP to redeliver`,
      result.error,
    );
  }
  if (result.recorded) {
    console.warn("CHIP webhook: recorded a refund made in the CHIP dashboard", {
      originalPurchaseId,
      gatewayRefundId,
      registrations: result.registration_ids.length,
    });
  } else {
    console.warn("CHIP webhook: refund made in the CHIP dashboard was not recorded", {
      originalPurchaseId,
      gatewayRefundId,
      reason: result.reason,
    });
  }
  return ack();
}

async function handleChargebackEvent(
  payload: ChipCallbackPayload,
  event: "charged_back" | "chargeback_reversed",
): Promise<NextResponse> {
  const chipPaymentId = payload.id;
  const purchaseId = extractRelatedPurchaseId(payload.related_to);
  const amountCents = payload.payment?.amount;
  if (
    !chipPaymentId ||
    !purchaseId ||
    (event === "charged_back" &&
      (typeof amountCents !== "number" || amountCents <= 0))
  ) {
    console.error("CHIP webhook: chargeback event that can't be recorded", {
      event: payload.event_type,
      chipPaymentId,
      purchaseId,
      amountCents,
    });
    return ack();
  }

  const result =
    event === "charged_back"
      ? await recordChargeback(
          chipPaymentId,
          purchaseId,
          amountCents as number,
          payload.transaction_data?.payment_method ?? null,
        )
      : await recordChargebackReversal(chipPaymentId, purchaseId);
  if ("error" in result) {
    return internalErrorResponse(
      `CHIP webhook: failed to record ${event} ${chipPaymentId} on purchase ${purchaseId}; asking CHIP to redeliver`,
      result.error,
    );
  }
  if (result.recorded) {
    console.warn(`CHIP webhook: recorded ${event}`, {
      chipPaymentId,
      purchaseId,
      chargebackId: result.chargeback_id,
      tournamentId: result.tournament_id,
    });
    if (event === "chargeback_reversed") {
      await purgeTournamentPages(result.tournament_id);
    }
  } else if (result.reason === "already_recorded") {
    console.info(`CHIP webhook: ${event} already recorded`, {
      chipPaymentId,
      purchaseId,
    });
  } else {
    console.error(`CHIP webhook: ${event} not recorded`, {
      chipPaymentId,
      purchaseId,
      reason: result.reason,
    });
  }
  return ack();
}

async function handleRefundEvent(
  payload: ChipCallbackPayload,
): Promise<NextResponse> {
  const outcome = chipRefundOutcome(payload.status, payload.event_type);
  if (outcome === "pending") {
    // pending_refund — the acquirer is still processing; the authoritative
    // `payment.refunded` event settles it later. Ack without changing state.
    return ack();
  }
  const paid = outcome === "refunded";

  // The success event carries a refund Payment whose `related_to` points at the
  // original purchase; the failure/pending events carry the original Purchase
  // directly (payload.id). A Payment's own id is never the purchase's.
  const originalPurchaseId = paid
    ? extractRelatedPurchaseId(payload.related_to)
    : (payload.id ?? null);
  if (!originalPurchaseId) {
    console.warn("CHIP webhook: refund event with no correlatable purchase id", {
      event: payload.event_type,
    });
    return ack();
  }

  const match = await findRefundForPurchase(
    originalPurchaseId,
    paid ? (payload.id ?? null) : null,
    paid ? (payload.payment?.amount ?? null) : null,
  );
  if ("error" in match) {
    return internalErrorResponse(
      `CHIP webhook: failed to look up the refund for refunded purchase ${originalPurchaseId}; asking CHIP to redeliver`,
      match.error,
    );
  }
  if (!match.checkoutRefundId) {
    if (paid && payload.id) {
      return handleOutOfBandRefund(payload, originalPurchaseId, payload.id);
    }
    console.warn("CHIP webhook: refund event, no matching refund row", {
      originalPurchaseId,
      event: payload.event_type,
    });
    return ack();
  }
  const checkoutRefundId = match.checkoutRefundId;

  // On success the refund Payment id (payload.id) is the CHIP refund id; a failure
  // event has none.
  const gatewayRefundId = paid ? (payload.id ?? null) : null;

  const { data: settled, error: rpcErr } = await supabaseAdmin.rpc("settle_refund", {
    p_checkout_refund_id: checkoutRefundId,
    p_gateway_refund_id: gatewayRefundId,
    p_paid: paid,
    p_gateway_fee_cents: paid ? chipFeeCents(payload.payment) : null,
  });
  if (rpcErr) {
    return internalErrorResponse(
      `CHIP webhook: settle_refund failed for checkout refund ${checkoutRefundId} (${paid ? "refunded" : "failed"}); asking CHIP to redeliver`,
      rpcErr,
    );
  }

  if (!paid) {
    console.error("CHIP webhook: refund failed", {
      checkoutRefundId,
      originalPurchaseId,
      event: payload.event_type,
    });
  }

  // Emails the player only if this delivery settled the refund or recorded its
  // first failure; a duplicate or a refund the sync response already settled
  // sends nothing. Sent after the 200, so an email outage can't make CHIP
  // redeliver. Never throws.
  afterResponse(() =>
    notifyRefundSettlement(checkoutRefundId, settled as SettleRefundResult | null),
  );

  return ack();
}

function verifySignature(rawBody: string, signature: string | null): boolean {
  if (!signature) {
    console.warn("CHIP webhook: missing X-Signature header");
    return false;
  }
  const publicKey = process.env.CHIP_WEBHOOK_PUBLIC_KEY;
  if (!publicKey) {
    console.error("CHIP webhook: CHIP_WEBHOOK_PUBLIC_KEY is not configured");
    return false;
  }
  const pem = normalizePublicKey(publicKey);
  try {
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(rawBody);
    verifier.end();
    const ok = verifier.verify(pem, signature, "base64");
    if (!ok) console.warn("CHIP webhook: signature did not match public key");
    return ok;
  } catch (err) {
    // Almost always a malformed PEM (e.g. surrounding quotes, missing newlines).
    console.error("CHIP webhook: public key parse/verify error", err);
    return false;
  }
}

async function handlePost(request: NextRequest): Promise<NextResponse> {
  // Must read the raw body before parsing — the signature is over these bytes.
  const raw = await request.text();

  if (!verifySignature(raw, request.headers.get("x-signature"))) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_SIGNATURE",
          message: "Signature verification failed",
        },
      },
      { status: 401 },
    );
  }

  let payload: ChipCallbackPayload;
  try {
    payload = JSON.parse(raw) as ChipCallbackPayload;
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request body" } },
      { status: 400 },
    );
  }

  // Refund events settle a refund, not a registration — route them out before the
  // registration path so a refund can't be mistaken for a purchase settlement.
  const chargebackEvent = chipChargebackEvent(payload.event_type);
  if (chargebackEvent) {
    return handleChargebackEvent(payload, chargebackEvent);
  }

  if (isChipRefundEvent(payload.event_type, payload.status)) {
    return handleRefundEvent(payload);
  }

  const purchaseId = payload.id;
  const reference = payload.reference;
  if (!purchaseId && !reference) {
    // Nothing to correlate; ack so CHIP stops retrying.
    console.warn("CHIP webhook: no id/reference to correlate", {
      event: payload.event_type,
    });
    return NextResponse.json({ data: { received: true } }, { status: 200 });
  }

  const outcome = chipOutcome(payload.status, payload.event_type);
  if (outcome === "pending") {
    // Intermediate / unrelated event — acknowledge without changing state.
    return NextResponse.json({ data: { received: true } }, { status: 200 });
  }
  const paid = outcome === "paid";

  const found = await findCheckoutAttempt(purchaseId, reference);
  if ("error" in found) {
    return internalErrorResponse(
      `CHIP webhook: failed to look up the checkout attempt for purchase ${purchaseId ?? reference}; asking CHIP to redeliver`,
      found.error,
    );
  }
  const attempt = found.attempt;
  if (!attempt) {
    console.warn("CHIP webhook: no matching checkout attempt", {
      purchaseId,
      reference,
    });
    return ack();
  }

  const settled = await settleCheckoutAttempt({
    attemptId: attempt.id,
    paid,
    amountCents: payload.purchase?.total ?? null,
    paymentMethod: payload.transaction_data?.payment_method ?? null,
    gatewayFeeCents: chipFeeCents(payload.payment),
  });
  if ("error" in settled) {
    return internalErrorResponse(
      `CHIP webhook: settle_checkout_attempt failed for attempt ${attempt.id} (${paid ? "paid" : "failed"}); asking CHIP to redeliver`,
      settled.error,
    );
  }
  const result = settled.result;

  if (result.amount_mismatch) {
    console.error("CHIP webhook: amount mismatch, checkout left pending", {
      checkoutAttemptId: attempt.id,
      purchaseId,
      paidAmount: payload.purchase?.total,
    });
  } else if (paid) {
    await purgeTournamentPages(attempt.tournament_id);

    followUpCheckoutSettlement(
      attempt.tournament_id,
      attempt.gateway_transaction_id,
      result,
    );
  }

  return NextResponse.json({ data: { received: true } }, { status: 200 });
}

export const POST = withAuditContext("webhook.chip", handlePost);
