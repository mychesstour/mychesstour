import { supabaseAdmin } from "@/services/supabase/admin";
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
  player_id: string;
  status: string;
  current_payment_id: string | null;
}

export interface CartState {
  statusByPlayer: Map<string, string>;
  live: LivePayment[];
}

export async function loadCartState(
  tournamentId: string,
  playerIds: string[],
): Promise<CartState> {
  const { data } = await supabaseAdmin
    .from("registrations")
    .select("player_id, status, current_payment_id")
    .eq("tournament_id", tournamentId)
    .in("player_id", playerIds);
  const registrations = (data ?? []) as RegistrationRow[];
  const statusByPlayer = new Map(
    registrations.map((r) => [r.player_id, r.status]),
  );

  const held = registrations.filter(
    (r) => r.status === "pending_payment" && r.current_payment_id,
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
      .select(
        "id, payer_user_id, checkout_url, status, total_gross_cents, due_at",
      )
      .in("id", attemptIds),
    supabaseAdmin
      .from("payments")
      .select(
        "checkout_attempt_id, fee_tier, gross_amount_cents, registration:registrations!registration_id(player_id, participant:player_profiles!player_id(first_name))",
      )
      .in("checkout_attempt_id", attemptIds)
      .order("id"),
  ]);

  const lineRows = lines ?? [];

  const live = (
    (attempts ?? []) as {
      id: string;
      payer_user_id: string | null;
      checkout_url: string | null;
      status: string;
      total_gross_cents: number;
      due_at: string;
    }[]
  )
    .filter(
      (a) =>
        a.status === "pending" && new Date(a.due_at).getTime() > Date.now(),
    )
    .map((a) => {
      const own = lineRows
        .filter((l) => l.checkout_attempt_id === a.id)
        .map((l) => ({
          participantId: l.registration?.player_id ?? "",
          name: l.registration?.participant?.first_name ?? null,
          feeTier: l.fee_tier ?? "standard",
          grossCents: l.gross_amount_cents,
        }));
      return {
        attemptId: a.id,
        payerUserId: a.payer_user_id,
        checkoutUrl: a.checkout_url,
        unlockAt: new Date(a.due_at).toISOString(),
        totalCents: a.total_gross_cents,
        participantIds: own.map((l) => l.participantId),
        lines: own,
      };
    });

  return { statusByPlayer, live };
}
