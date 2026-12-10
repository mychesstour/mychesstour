import { supabaseAdmin } from "@/services/supabase/admin";
import { normalizePublicKey } from "@/services/chip/public-key";
import {
  chipOutcome,
  chipRefundOutcome,
  isChipRefundEvent,
  chipChargebackEvent,
} from "@/services/chip/chip";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { notifyRegistrationConfirmed } from "@/services/registrations/notify";
import {
  findCheckoutAttempt,
  settleCheckoutAttempt,
} from "@/services/checkout/settle";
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
import {
  findPrizeFundingForPurchase,
  settlePrizeFunding,
} from "@/services/prizes/funding";
import { onTournamentListed } from "@/services/prizes/funding-requests";
import {
  findPrizeReturnForPurchase,
  settlePrizeReturn,
} from "@/services/prizes/returns";
import { revalidateTag } from "next/cache";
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
  payment?: { amount?: number } | null;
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
  chipRefundId: string,
): Promise<NextResponse> {
  const result = await recordOutOfBandRefund(
    originalPurchaseId,
    chipRefundId,
    payload.payment?.amount ?? null,
    payload.transaction_data?.payment_method ?? null,
  );
  if ("error" in result) {
    return internalErrorResponse(
      `CHIP webhook: failed to record out-of-band refund ${chipRefundId} on purchase ${originalPurchaseId}; asking CHIP to redeliver`,
      result.error,
    );
  }
  if (result.recorded) {
    console.warn("CHIP webhook: recorded a refund made in the CHIP dashboard", {
      originalPurchaseId,
      chipRefundId,
      registrations: result.registration_ids.length,
    });
  } else {
    console.warn("CHIP webhook: refund made in the CHIP dashboard was not recorded", {
      originalPurchaseId,
      chipRefundId,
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

  const prizeReturn = await findPrizeReturnForPurchase(
    originalPurchaseId,
    paid ? (payload.id ?? null) : null,
    paid ? (payload.payment?.amount ?? null) : null,
  );
  if ("error" in prizeReturn) {
    return internalErrorResponse(
      `CHIP webhook: failed to look up a prize return for refunded purchase ${originalPurchaseId}; asking CHIP to redeliver`,
      prizeReturn.error,
    );
  }
  if (prizeReturn.isPrizeFunding) {
    return handlePrizeReturnEvent(payload, originalPurchaseId, prizeReturn.returnId, paid);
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
  if (!match.refundId) {
    if (paid && payload.id) {
      return handleOutOfBandRefund(payload, originalPurchaseId, payload.id);
    }
    console.warn("CHIP webhook: refund event, no matching refund row", {
      originalPurchaseId,
      event: payload.event_type,
    });
    return ack();
  }
  const refund = { id: match.refundId };

  // On success the refund Payment id (payload.id) is the CHIP refund id; a failure
  // event has none.
  const chipRefundId = paid ? (payload.id ?? null) : null;

  const { data: settled, error: rpcErr } = await supabaseAdmin.rpc("settle_refund", {
    p_refund_id: refund.id,
    p_chip_refund_id: chipRefundId,
    p_paid: paid,
    p_payment_method: payload.transaction_data?.payment_method ?? null,
  });
  if (rpcErr) {
    return internalErrorResponse(
      `CHIP webhook: settle_refund failed for refund ${refund.id} (${paid ? "refunded" : "failed"}); asking CHIP to redeliver`,
      rpcErr,
    );
  }

  if (!paid) {
    console.error("CHIP webhook: refund failed", {
      refundId: refund.id,
      originalPurchaseId,
      event: payload.event_type,
    });
  }

  // Emails the player only if this delivery settled the refund or recorded its
  // first failure; a duplicate or a refund the sync response already settled
  // sends nothing. Sent after the 200, so an email outage can't make CHIP
  // redeliver. Never throws.
  afterResponse(() =>
    notifyRefundSettlement(refund.id, settled as SettleRefundResult | null),
  );

  return ack();
}

async function handlePrizeReturnEvent(
  payload: ChipCallbackPayload,
  originalPurchaseId: string,
  returnId: string | null,
  paid: boolean,
): Promise<NextResponse> {
  if (!returnId) {
    console.warn("CHIP webhook: refund event on a prize funding purchase, no matching prize return", {
      originalPurchaseId,
      event: payload.event_type,
    });
    return ack();
  }
  const settled = await settlePrizeReturn(
    returnId,
    paid ? (payload.id ?? null) : null,
    paid,
    payload.transaction_data?.payment_method ?? null,
  );
  if ("error" in settled) {
    return internalErrorResponse(
      `CHIP webhook: settle_prize_return failed for return ${returnId} (${paid ? "refunded" : "failed"}); asking CHIP to redeliver`,
      settled.error,
    );
  }
  if (!paid) {
    console.error("CHIP webhook: prize return failed", {
      returnId,
      originalPurchaseId,
      event: payload.event_type,
    });
  }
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

  // A sponsor paying into a platform-distributed prize pool (#523) uses this
  // same webhook. Its purchase is a prize_fundings row, not a registration
  // payment, and must never reach settle_checkout_attempt: routed out
  // first, the way refunds are.
  const funding = await findPrizeFundingForPurchase(purchaseId, reference);
  if ("error" in funding) {
    return internalErrorResponse(
      `CHIP webhook: failed to look up a prize funding for purchase ${purchaseId ?? reference}; asking CHIP to redeliver`,
      funding.error,
    );
  }
  if (funding.id) {
    const {
      error: fundingError,
      wentLive,
      tournamentId,
    } = await settlePrizeFunding({
      fundingId: funding.id,
      paid,
      amountCents: payload.purchase?.total ?? null,
      paymentMethod: payload.transaction_data?.payment_method ?? null,
    });
    if (fundingError) {
      return internalErrorResponse(
        `CHIP webhook: settle_prize_funding failed for funding ${funding.id} (${paid ? "paid" : "failed"}); asking CHIP to redeliver`,
        fundingError,
      );
    }
    // The payment that completed the pool listed the tournament: show it now
    // and tell the organizer.
    if (wentLive && tournamentId) await onTournamentListed(tournamentId);
    return ack();
  }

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
    const { data: tournament } = await supabaseAdmin
      .from("tournaments")
      .select("slug")
      .eq("id", attempt.tournament_id)
      .maybeSingle();

    revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
    if (tournament?.slug) {
      revalidateTag(tournamentTag(tournament.slug), PURGE_PROFILE);
    }

    for (const registrationId of result.newly_confirmed) {
      afterResponse(() => notifyRegistrationConfirmed(registrationId));
    }
  }

  return NextResponse.json({ data: { received: true } }, { status: 200 });
}

export const POST = withAuditContext("webhook.chip", handlePost);
