import { supabaseAdmin } from "@/services/supabase/admin";
import {
  chipFeeCents,
  chipOutcome,
  getChipPurchase,
} from "@/services/chip/chip";
import type { RegistrationRow } from "../types";
import { followUpCheckoutSettlement } from "@/services/checkout/follow-up";
import { runWithAuditContext } from "@/services/supabase/audit-context";
import { afterResponse } from "@/lib/http/after-response";
import { purgeTournamentPages } from "@/services/tournaments/purge-pages";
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
  "id, player_id, tournament_id, status, created_at, confirmed_at, cancelled_at, cancellation_reason, current_payment_id, ...tournament_entry_fees!registrations_tournament_id_entry_fee_id_fkey(tier)";

function isPastHold(dueAt: string): boolean {
  return Date.now() >= new Date(dueAt).getTime();
}

async function reconcileAttempt(
  attempt: CheckoutAttemptRow,
): Promise<Reconciled> {
  if (!attempt.gateway_transaction_id) return "unsettled";
  try {
    const purchase = await getChipPurchase(attempt.gateway_transaction_id);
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
      gatewayFeeCents: chipFeeCents(purchase.payment),
    });
    if ("error" in settled || settled.result.amount_mismatch) {
      return "unsettled";
    }
    if (!settled.result.already_processed) {
      afterResponse(() => purgeTournamentPages(attempt.tournament_id));
    }
    followUpCheckoutSettlement(
      attempt.tournament_id,
      attempt.gateway_transaction_id,
      settled.result,
    );
    return "paid";
  } catch {
    return "unsettled";
  }
}

async function expireIfStale(registrationId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.rpc("expire_stale_pending_payments", {
    p_registration_id: registrationId,
  });
  return Array.isArray(data) && data.length > 0;
}

async function attemptOfPayment(
  paymentId: number | null,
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
  const reg = data as RegistrationRow & { current_payment_id: number | null };

  if (reg.status === "confirmed") {
    return { state: "confirmed", registration: reg };
  }
  const wasFailed =
    reg.status === "cancelled" && reg.cancellation_reason === "payment_failed";
  if (reg.status !== "pending_payment" && !wasFailed) {
    return { state: "none", registration: reg };
  }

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
      registration: {
        ...reg,
        status: "cancelled",
        cancellation_reason: "payment_failed",
      },
    };
  }
  if (
    (outcome === "pending" || !attempt?.gateway_transaction_id) &&
    (!attempt || isPastHold(attempt.due_at)) &&
    (await expireIfStale(reg.id))
  ) {
    return {
      state: "failed",
      registration: {
        ...reg,
        status: "cancelled",
        cancellation_reason: "payment_expired",
      },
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
  } else if (outcome === "pending" || !attempt.gateway_transaction_id) {
    const held = (await registrationsOf(attemptId)).find(
      (r) => r.status === "pending_payment",
    );
    if (held && isPastHold(attempt.due_at) && (await expireIfStale(held.id))) {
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
