import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  createChipPurchase,
  PAYMENT_TIMEOUT_MINUTES,
} from "@/services/chip/chip";
import type { PurchasesResponse } from "@/services/chip/interfaces/purchases-response";
import { toTitleCase } from "@/app/tournaments/utils";
import { afterResponse } from "@/lib/http/after-response";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { notifyRegistrationConfirmed } from "@/services/registrations/notify";
import { settleCheckoutAttempt } from "@/services/checkout/settle";
import type { CheckoutResponse } from "@/app/tournaments/[slug]/register/types";

export interface ReturnPaths {
  register: string;
  success: string;
  failure: string;
}

export interface CheckoutLine {
  registrationId: string;
  participantId: string;
  participantName: string | null;
  feeTier: string;
  grossCents: number;
}

export interface Payer {
  email: string;
  name: string | null;
}

export interface StartedCheckout {
  attemptId: string;
  totalCents: number;
  lines: CheckoutLine[];
}

export function returnPathsFor(slug: string, attemptId: string): ReturnPaths {
  const base = `/tournaments/${slug}/register`;
  const query = `?checkout=${encodeURIComponent(attemptId)}`;
  return {
    register: base,
    success: `${base}/success${query}`,
    failure: `${base}/failure${query}`,
  };
}

export function chipProductName(
  tournamentName: string,
  line: Pick<CheckoutLine, "participantName" | "feeTier">,
): string {
  const tier = `${toTitleCase(line.feeTier || "standard")} entry`;
  return [
    tournamentName,
    line.participantName && `Player: ${line.participantName}`,
    tier,
  ]
    .filter(Boolean)
    .join(" · ");
}

function itemsOf(checkout: StartedCheckout): CheckoutResponse["data"]["items"] {
  return checkout.lines.map((line) => ({
    registration_id: line.registrationId,
    participant_id: line.participantId,
  }));
}

async function settleFreeCheckout(
  checkout: StartedCheckout,
  returnTo: ReturnPaths,
): Promise<NextResponse> {
  const settled = await settleCheckoutAttempt({
    attemptId: checkout.attemptId,
    paid: true,
    amountCents: 0,
    paymentMethod: "free",
  });
  if ("error" in settled) {
    return internalErrorResponse(
      "POST /api/v1/tournaments/[slug]/checkout: free settle failed",
      settled.error,
    );
  }

  for (const registrationId of settled.result.newly_confirmed) {
    afterResponse(() => notifyRegistrationConfirmed(registrationId));
  }

  return NextResponse.json<CheckoutResponse>(
    { data: { redirect_url: returnTo.success, items: itemsOf(checkout) } },
    { status: 201 },
  );
}

export async function payForCheckout(
  checkout: StartedCheckout,
  returnTo: ReturnPaths,
  tournamentName: string,
  payer: Payer,
): Promise<NextResponse> {
  if (checkout.totalCents === 0) return settleFreeCheckout(checkout, returnTo);

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  let purchase: PurchasesResponse;
  try {
    purchase = await createChipPurchase({
      purchase: {
        currency: "MYR",
        due_strict: true,
        products: checkout.lines.map((line) => ({
          name: chipProductName(tournamentName, line),
          price: line.grossCents,
          quantity: "1",
        })),
      },
      client: payer.name
        ? { email: payer.email, full_name: payer.name }
        : { email: payer.email },
      reference: checkout.attemptId,
      success_redirect: `${siteUrl}${returnTo.success}`,
      failure_redirect: `${siteUrl}${returnTo.failure}`,
      cancel_redirect: `${siteUrl}${returnTo.register}`,
      send_receipt: true,
      due: Math.floor(Date.now() / 1000) + PAYMENT_TIMEOUT_MINUTES * 60,
    });
  } catch (err) {
    console.error("CHIP purchase creation failed:", err);
    return NextResponse.json(
      {
        error: {
          code: "PAYMENT_GATEWAY_ERROR",
          message: "Unable to initiate payment. Please try again.",
        },
      },
      { status: 503 },
    );
  }

  const { error: updateError } = await supabaseAdmin
    .from("checkout_attempts")
    .update({
      chip_purchase_id: purchase.id,
      checkout_url: purchase.checkout_url,
    })
    .eq("id", checkout.attemptId);
  if (updateError) {
    console.error(
      "Failed to record the CHIP purchase for checkout attempt",
      checkout.attemptId,
      updateError,
    );
  }

  return NextResponse.json<CheckoutResponse>(
    {
      data: { checkout_url: purchase.checkout_url, items: itemsOf(checkout) },
    },
    { status: 201 },
  );
}
