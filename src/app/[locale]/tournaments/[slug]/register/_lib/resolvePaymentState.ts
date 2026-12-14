import { supabaseAdmin } from "@/services/supabase/admin";
import {
  chipOutcome,
  getChipPurchase,
  PAYMENT_TIMEOUT_INTERVAL,
  PAYMENT_TIMEOUT_MINUTES,
} from "@/services/chip/chip";
import type { RegistrationRow } from "../types";
import { notifyRegistrationConfirmed } from "@/services/registrations/notify";
import { afterResponse } from "@/lib/http/after-response";
import { runWithAuditContext } from "@/services/supabase/audit-context";
import {
  getCheckoutAttempt,
  settleCheckoutAttempt,
  type CheckoutAttemptRow,
} from "@/services/checkout/settle";

export type PaymentState = "confirmed" | "pending" | "failed" | "none";

export interface ResolvedPayment {
  state: PaymentState;
  registration: RegistrationRow | null;
}

export interface ResolvedCheckout {
  state: PaymentState;
  tournamentId: string | null;
  registrations: RegistrationRow[];
}

type Reconciled = "paid" | "failed" | "pending" | "unsettled";

const REGISTRATION_COLUMNS =
  "id, player_id, tournament_id, fee_tier, status, registered_at, confirmed_at, cancelled_at, cancellation_reason, current_payment_id";

function isPastHold(since: string): boolean {
  return (
    Date.now() - new Date(since).getTime() > PAYMENT_TIMEOUT_MINUTES * 60_000
  );
}

async function reconcileAttempt(
  attempt: CheckoutAttemptRow,
): Promise<Reconciled> {
  if (!attempt.chip_purchase_id) return "unsettled";
  try {
    const purchase = await getChipPurchase(attempt.chip_purchase_id);
    const outcome = chipOutcome(purchase.status);
    const amountCents = purchase.purchase?.total ?? null;

    if (outcome === "pending") return "pending";
    if (outcome === "failed") {
      if (attempt.status === "pending") {
        await settleCheckoutAttempt({
          attemptId: attempt.id,
          paid: false,
          amountCents,
        });
      }
      return "failed";
    }

    const settled = await settleCheckoutAttempt({
      attemptId: attempt.id,
      paid: true,
      amountCents,
      paymentMethod: purchase.transaction_data?.payment_method ?? null,
    });
    if ("error" in settled || settled.result.amount_mismatch) {
      return "unsettled";
    }
    for (const registrationId of settled.result.newly_confirmed) {
      afterResponse(() => notifyRegistrationConfirmed(registrationId));
    }
    return "paid";
  } catch {
    return "unsettled";
  }
}

async function expireIfStale(registrationId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.rpc("expire_stale_pending_payments", {
    p_ttl: PAYMENT_TIMEOUT_INTERVAL,
    p_registration_id: registrationId,
  });
  return Array.isArray(data) && data.length > 0;
}

async function attemptOfPayment(
  paymentId: string | null,
): Promise<CheckoutAttemptRow | null> {
  if (!paymentId) return null;
  const { data: payment } = await supabaseAdmin
    .from("payments")
    .select("checkout_attempt_id")
    .eq("id", paymentId)
    .maybeSingle();
  const attemptId = (payment as { checkout_attempt_id: string | null } | null)
    ?.checkout_attempt_id;
  return attemptId ? getCheckoutAttempt(attemptId) : null;
}

export function resolvePaymentState(
  tournamentId: string,
  playerId: string,
  actorId: string,
): Promise<ResolvedPayment> {
  return runWithAuditContext(
    "registration.payment-return",
    () => resolveRegistrationInScope(tournamentId, playerId),
    actorId,
  );
}

async function resolveRegistrationInScope(
  tournamentId: string,
  playerId: string,
): Promise<ResolvedPayment> {
  const { data } = await supabaseAdmin
    .from("registrations")
    .select(REGISTRATION_COLUMNS)
    .eq("player_id", playerId)
    .eq("tournament_id", tournamentId)
    .maybeSingle();

  if (!data) return { state: "none", registration: null };
  const reg = data as RegistrationRow & { current_payment_id: string | null };

  if (reg.status === "confirmed") {
    return { state: "confirmed", registration: reg };
  }
  if (reg.status !== "pending_payment" && reg.status !== "failed_payment") {
    return { state: "none", registration: reg };
  }

  const wasFailed = reg.status === "failed_payment";
  const attempt = await attemptOfPayment(reg.current_payment_id);
  const outcome = attempt ? await reconcileAttempt(attempt) : "unsettled";

  if (outcome === "paid") {
    return {
      state: "confirmed",
      registration: { ...reg, status: "confirmed" },
    };
  }
  if (wasFailed) return { state: "failed", registration: reg };
  if (outcome === "failed") {
    return {
      state: "failed",
      registration: { ...reg, status: "failed_payment" },
    };
  }
  if (
    (outcome === "pending" || !attempt?.chip_purchase_id) &&
    isPastHold(reg.registered_at) &&
    (await expireIfStale(reg.id))
  ) {
    return {
      state: "failed",
      registration: { ...reg, status: "cancelled_payment" },
    };
  }
  return { state: "pending", registration: reg };
}

export function resolveCheckoutState(
  attemptId: string,
  actorId: string,
): Promise<ResolvedCheckout> {
  return runWithAuditContext(
    "registration.payment-return",
    () => resolveCheckoutInScope(attemptId, actorId),
    actorId,
  );
}

async function registrationsOf(attemptId: string): Promise<RegistrationRow[]> {
  const { data: lines } = await supabaseAdmin
    .from("payments")
    .select("id, registration_id")
    .eq("checkout_attempt_id", attemptId)
    .order("id");
  const ids = ((lines ?? []) as { registration_id: string }[]).map(
    (l) => l.registration_id,
  );
  if (ids.length === 0) return [];
  const { data } = await supabaseAdmin
    .from("registrations")
    .select(REGISTRATION_COLUMNS)
    .in("id", ids);
  const byId = new Map(
    ((data ?? []) as RegistrationRow[]).map((r) => [r.id, r]),
  );
  return ids.map((id) => byId.get(id)).filter((r): r is RegistrationRow => !!r);
}

async function resolveCheckoutInScope(
  attemptId: string,
  actorId: string,
): Promise<ResolvedCheckout> {
  const attempt = await getCheckoutAttempt(attemptId);
  if (!attempt || attempt.payer_user_id !== actorId) {
    return { state: "none", tournamentId: null, registrations: [] };
  }

  const outcome =
    attempt.status === "paid" ? "paid" : await reconcileAttempt(attempt);

  let state: PaymentState = "pending";
  if (outcome === "paid") {
    state = "confirmed";
  } else if (outcome === "failed" || attempt.status === "failed") {
    state = "failed";
  } else if (outcome === "pending" || !attempt.chip_purchase_id) {
    const held = (await registrationsOf(attemptId)).find(
      (r) => r.status === "pending_payment",
    );
    if (
      held &&
      isPastHold(held.registered_at) &&
      (await expireIfStale(held.id))
    ) {
      state = "failed";
    }
  }

  const registrations = await registrationsOf(attemptId);
  if (
    state === "pending" &&
    !registrations.some((r) => r.status === "pending_payment")
  ) {
    state =
      registrations.length > 0 &&
      registrations.every((r) => r.status === "confirmed")
        ? "confirmed"
        : "failed";
  }

  return { state, tournamentId: attempt.tournament_id, registrations };
}
