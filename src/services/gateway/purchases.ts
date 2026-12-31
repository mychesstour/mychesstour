import {
  cancelChipPurchase,
  chipFeeCents,
  chipOutcome,
  chipRefundOutcome,
  createChipPurchase,
  getChipPurchase,
  refundChipPurchase,
} from "@/services/chip/chip";
import type { PurchasesResponse } from "@/services/chip/interfaces/purchases-response";
import { isPendingRefund } from "@/services/chip/interfaces/refund-response";

export { describePaymentMethod } from "@/services/chip/payment-method-label";

const NOTES_MAX_LENGTH = 10_000;

export interface NewPurchase {
  reference: string;
  items: { name: string; priceCents: number }[];
  notes: string;
  timezone: string;
  payer: { email: string; name: string | null };
  dueAt: string;
  successUrl: string;
  failureUrl: string;
  cancelUrl: string;
}

export interface GatewayPurchase {
  outcome: "paid" | "failed" | "pending";
  refund: "none" | "processing" | "refunded";
  totalCents: number | null;
  refundableCents: number | null;
  lastRefundId: string | null;
  paymentMethod: string | null;
  feeCents: number | null;
}

export type RefundResult =
  | { status: "refunded"; refundId: string; feeCents: number | null }
  | { status: "processing" }
  | { status: "failed" };

export async function createPurchase(
  purchase: NewPurchase,
): Promise<{ id: string; checkoutUrl: string }> {
  const { payer } = purchase;
  const created = await createChipPurchase({
    purchase: {
      currency: "MYR",
      due_strict: true,
      notes: purchase.notes.slice(0, NOTES_MAX_LENGTH),
      timezone: purchase.timezone,
      products: purchase.items.map((item) => ({
        name: item.name,
        price: item.priceCents,
        quantity: "1",
      })),
    },
    client: payer.name
      ? { email: payer.email, full_name: payer.name }
      : { email: payer.email },
    reference: purchase.reference,
    success_redirect: purchase.successUrl,
    failure_redirect: purchase.failureUrl,
    cancel_redirect: purchase.cancelUrl,
    send_receipt: true,
    due: Math.floor(new Date(purchase.dueAt).getTime() / 1000),
  });
  return { id: created.id, checkoutUrl: created.checkout_url };
}

function refundStateOf(purchase: PurchasesResponse): GatewayPurchase["refund"] {
  if (purchase.status === "pending_refund") return "processing";
  return purchase.status === "refunded" ? "refunded" : "none";
}

function lastRefundIdOf(purchase: PurchasesResponse): string | null {
  const entry = [...(purchase.status_history ?? [])]
    .reverse()
    .find((h) => h.status === "refunded" && h.related_object?.id);
  return entry?.related_object?.id ?? null;
}

export async function getPurchase(id: string): Promise<GatewayPurchase> {
  const purchase = await getChipPurchase(id);
  return {
    outcome: chipOutcome(purchase.status),
    refund: refundStateOf(purchase),
    totalCents: purchase.purchase?.total ?? null,
    refundableCents: purchase.refundable_amount ?? null,
    lastRefundId: lastRefundIdOf(purchase),
    paymentMethod: purchase.transaction_data?.payment_method ?? null,
    feeCents: chipFeeCents(purchase.payment),
  };
}

export async function cancelPurchase(id: string): Promise<void> {
  await cancelChipPurchase(id);
}

export async function refundPurchase(
  id: string,
  amountCents?: number,
): Promise<RefundResult> {
  const result =
    amountCents === undefined
      ? await refundChipPurchase(id)
      : await refundChipPurchase(id, { amount: amountCents });
  if (!isPendingRefund(result)) {
    return {
      status: "refunded",
      refundId: result.id,
      feeCents: chipFeeCents(result.payment),
    };
  }
  return chipRefundOutcome(result.status) === "failed"
    ? { status: "failed" }
    : { status: "processing" };
}
