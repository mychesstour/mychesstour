import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { createChipPurchase } from "@/services/chip/chip";
import type { PurchasesResponse } from "@/services/chip/interfaces/purchases-response";
import { toTitleCase } from "@/app/[locale]/tournaments/utils";
import {
  formatCalendarDateRange,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { afterResponse } from "@/lib/http/after-response";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { notifyRegistrationsConfirmed } from "@/services/registrations/notify";
import { settleCheckoutAttempt } from "@/services/checkout/settle";
import { purgeTournamentPages } from "@/services/tournaments/purge-pages";
import type { CheckoutResponse } from "@/app/[locale]/tournaments/[slug]/register/types";
import type { Locale } from "@/i18n/locales";
import { localizePath } from "@/i18n/paths";
import { errorText } from "@/i18n/api-locale";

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

export interface ReceiptTournament {
  name: string;
  start_date: string;
  end_date: string;
  timezone: string | null;
  venue_name: string | null;
  venue_city: string | null;
  venue_state: string | null;
}

export interface Payer {
  email: string;
  name: string | null;
}

export interface StartedCheckout {
  attemptId: string;
  totalCents: number;
  dueAt: string;
  lines: CheckoutLine[];
}

export function returnPathsFor(
  slug: string,
  attemptId: string,
  locale: Locale,
): ReturnPaths {
  const base = localizePath(`/tournaments/${slug}/register`, locale);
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
  const tier =
    line.feeTier === "oku"
      ? "Entry"
      : `${toTitleCase(line.feeTier || "standard")} entry`;
  return [
    tournamentName,
    line.participantName && `Player: ${line.participantName}`,
    tier,
  ]
    .filter(Boolean)
    .join(" · ");
}

const CHIP_NOTES_MAX_LENGTH = 10_000;

function oneLine(text: string | null): string {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim().replace(/,+$/, ""))
    .filter(Boolean)
    .join(", ");
}

export function chipReceiptNotes(tournament: ReceiptTournament): string {
  const dates = formatCalendarDateRange(
    tournament.start_date,
    tournament.end_date,
    resolveTimeZone(tournament.timezone),
  );
  const address = oneLine(tournament.venue_city);
  const state = oneLine(tournament.venue_state);
  const venue = [
    oneLine(tournament.venue_name),
    address,
    address.toLowerCase().includes(state.toLowerCase()) ? "" : state,
  ]
    .filter(Boolean)
    .join(", ");
  return [dates, venue]
    .filter(Boolean)
    .join(" · ")
    .slice(0, CHIP_NOTES_MAX_LENGTH);
}

function itemsOf(checkout: StartedCheckout): CheckoutResponse["data"]["items"] {
  return checkout.lines.map((line) => ({
    registration_id: line.registrationId,
    participant_id: line.participantId,
  }));
}

async function settleFreeCheckout(
  checkout: StartedCheckout,
  tournamentId: string,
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

  await purgeTournamentPages(tournamentId);

  const confirmed = settled.result.newly_confirmed;
  if (confirmed.length > 0) {
    afterResponse(() => notifyRegistrationsConfirmed(confirmed));
  }

  return NextResponse.json<CheckoutResponse>(
    { data: { redirect_url: returnTo.success, items: itemsOf(checkout) } },
    { status: 201 },
  );
}

export async function payForCheckout(
  checkout: StartedCheckout,
  returnTo: ReturnPaths,
  tournament: ReceiptTournament & { id: string },
  payer: Payer,
): Promise<NextResponse> {
  if (checkout.totalCents === 0) {
    return settleFreeCheckout(checkout, tournament.id, returnTo);
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  let purchase: PurchasesResponse;
  try {
    purchase = await createChipPurchase({
      purchase: {
        currency: "MYR",
        due_strict: true,
        notes: chipReceiptNotes(tournament),
        timezone: resolveTimeZone(tournament.timezone),
        products: checkout.lines.map((line) => ({
          name: chipProductName(tournament.name, line),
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
      due: Math.floor(new Date(checkout.dueAt).getTime() / 1000),
    });
  } catch (err) {
    console.error("CHIP purchase creation failed:", err);
    return NextResponse.json(
      {
        error: {
          code: "PAYMENT_GATEWAY_ERROR",
          message: errorText("paymentFailed"),
        },
      },
      { status: 503 },
    );
  }

  const { error: updateError } = await supabaseAdmin
    .from("checkout_attempts")
    .update({
      gateway_transaction_id: purchase.id,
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
