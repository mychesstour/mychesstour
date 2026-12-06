import { supabaseAdmin } from "@/services/supabase/admin";
import { PAYMENT_TIMEOUT_MINUTES } from "@/services/chip/chip";
import type { InProgressLine } from "../_components/PaymentInProgress";

interface LivePayment {
  attemptId: string;
  payerUserId: string | null;
  checkoutUrl: string | null;
  unlockAt: string;
  totalCents: number;
  participantIds: string[];
  lines: (InProgressLine & { participantId: string })[];
}

interface RegistrationRow {
  user_id: string;
  status: string;
  registered_at: string;
  current_payment_id: string | null;
}

export interface CartState {
  statusByPlayer: Map<string, string>;
  live: LivePayment[];
}

function holdLive(registeredAt: string): boolean {
  return (
    Date.now() - new Date(registeredAt).getTime() <
    PAYMENT_TIMEOUT_MINUTES * 60_000
  );
}

export async function loadCartState(
  tournamentId: string,
  playerIds: string[],
): Promise<CartState> {
  const { data } = await supabaseAdmin
    .from("registrations")
    .select("user_id, status, registered_at, current_payment_id")
    .eq("tournament_id", tournamentId)
    .in("user_id", playerIds);
  const registrations = (data ?? []) as RegistrationRow[];
  const statusByPlayer = new Map(
    registrations.map((r) => [r.user_id, r.status]),
  );

  const held = registrations.filter(
    (r) =>
      r.status === "pending_payment" &&
      r.current_payment_id &&
      holdLive(r.registered_at),
  );
  if (held.length === 0) return { statusByPlayer, live: [] };

  const { data: current } = await supabaseAdmin
    .from("payments")
    .select("id, checkout_attempt_id")
    .in(
      "id",
      held.map((r) => r.current_payment_id as string),
    );
  const attemptOf = new Map(
    ((current ?? []) as { id: string; checkout_attempt_id: string | null }[])
      .filter((p) => p.checkout_attempt_id)
      .map((p) => [p.id, p.checkout_attempt_id as string]),
  );
  const attemptIds = [...new Set(attemptOf.values())];
  if (attemptIds.length === 0) return { statusByPlayer, live: [] };

  const [{ data: attempts }, { data: lines }] = await Promise.all([
    supabaseAdmin
      .from("checkout_attempts")
      .select("id, payer_user_id, checkout_url, status, total_gross_cents")
      .in("id", attemptIds),
    supabaseAdmin
      .from("payments")
      .select(
        "checkout_attempt_id, fee_tier, gross_amount_cents, registration:registrations!registration_id(user_id, participant:users!user_id(first_name))",
      )
      .in("checkout_attempt_id", attemptIds)
      .order("id"),
  ]);

  const lineRows = (lines ?? []) as unknown as {
    checkout_attempt_id: string;
    fee_tier: string | null;
    gross_amount_cents: number;
    registration: {
      user_id: string | null;
      participant: { first_name: string | null } | null;
    } | null;
  }[];

  const live = (
    (attempts ?? []) as {
      id: string;
      payer_user_id: string | null;
      checkout_url: string | null;
      status: string;
      total_gross_cents: number;
    }[]
  )
    .filter((a) => a.status === "pending")
    .map((a) => {
      const since = held
        .filter((r) => attemptOf.get(r.current_payment_id!) === a.id)
        .reduce(
          (latest, r) => (r.registered_at > latest ? r.registered_at : latest),
          "",
        );
      const own = lineRows
        .filter((l) => l.checkout_attempt_id === a.id)
        .map((l) => ({
          participantId: l.registration?.user_id ?? "",
          name: l.registration?.participant?.first_name ?? null,
          feeTier: l.fee_tier ?? "standard",
          grossCents: l.gross_amount_cents,
        }));
      return {
        attemptId: a.id,
        payerUserId: a.payer_user_id,
        checkoutUrl: a.checkout_url,
        unlockAt: new Date(
          new Date(since).getTime() + PAYMENT_TIMEOUT_MINUTES * 60_000,
        ).toISOString(),
        totalCents: a.total_gross_cents,
        participantIds: own.map((l) => l.participantId),
        lines: own,
      };
    });

  return { statusByPlayer, live };
}
