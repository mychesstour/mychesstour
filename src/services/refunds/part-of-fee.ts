import { supabaseAdmin } from "@/services/supabase/admin";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { refundableCents } from "@/lib/refunds/state";
import { formatRinggit, parseSentinel } from "@/services/payouts/format";

export interface RefundablePlayer {
  registration_id: string;
  name: string;
  gross_amount_cents: number;
  refundable_cents: number;
  refund_waiting: boolean;
}

export async function loadRefundablePlayers(
  tournamentId: string,
): Promise<{ data: RefundablePlayer[] } | { error: unknown }> {
  const [registrations, chargedBack] = await Promise.all([
    supabaseAdmin
      .from("registrations")
      .select(
        `id,
        player:players!player_id(first_name, last_name),
        payment:payments!current_payment_id(
          gross_amount_cents,
          refunds!refunds_payment_id_registration_id_fkey(
            amount_cents,
            checkout_refund:checkout_refunds!checkout_refund_id(processed_at)
          )
        )`,
      )
      .eq("tournament_id", tournamentId)
      .eq("status", "confirmed")
      .order("created_at", { ascending: true }),
    loadChargedBackIds([tournamentId]),
  ]);
  const error = registrations.error ?? chargedBack.error;
  if (error) return { error };

  return {
    data: (registrations.data ?? []).flatMap(({ id, player, payment }) => {
      const refundable_cents = refundableCents(payment);
      if (!payment || refundable_cents <= 0 || chargedBack.ids.has(id)) {
        return [];
      }
      return [
        {
          registration_id: id,
          name:
            [player?.first_name, player?.last_name].filter(Boolean).join(" ") ||
            "Unknown player",
          gross_amount_cents: payment.gross_amount_cents,
          refundable_cents,
          refund_waiting: payment.refunds.some(
            (refund) => !refund.checkout_refund.processed_at,
          ),
        },
      ];
    }),
  };
}

const NOT_ALLOWED: Record<string, string> = {
  tournament_not_published:
    "Only a published tournament's fees can be refunded in part. A cancelled one is refunded in full.",
  player_not_paid:
    "One of these players no longer has a paid entry. Reload the page and choose again.",
  charged_back:
    "The bank already returned one of these players' payments, so it can't be refunded. Reload the page and choose again.",
};

function refusal(message: string): { code: string; message: string } | null {
  if (message.startsWith("REFUND_ALREADY_QUEUED")) {
    return {
      code: "REFUND_ALREADY_QUEUED",
      message:
        "One of these players already has a refund on its way. Wait for it to finish, then try again.",
    };
  }
  const parsed = parseSentinel(message);
  if (parsed?.sentinel === "REFUND_NOT_ALLOWED") {
    return {
      code: "REFUND_NOT_ALLOWED",
      message: NOT_ALLOWED[parsed.detail] ?? "These players can't be refunded.",
    };
  }
  if (parsed?.sentinel === "REFUND_EXCEEDS_PAYMENT") {
    return {
      code: "REFUND_EXCEEDS_PAYMENT",
      message: `One of these players only has ${formatRinggit(Number(parsed.detail))} left to refund.`,
    };
  }
  if (parsed?.sentinel === "REFUND_BLOCKED_BY_PAYOUT") {
    return {
      code: "REFUND_BLOCKED_BY_PAYOUT",
      message:
        parsed.detail === "sending"
          ? "A payout to the organizer is being sent. Wait for it to settle, then try again."
          : `The organizer has already been paid out. They must pay back ${formatRinggit(Number(parsed.detail))}, and it must be recorded, before these refunds can be made.`,
    };
  }
  return null;
}

export type RefundPartResult =
  | { ok: true; refunds: number; totalCents: number }
  | { ok: false; kind: "forbidden" | "not_found" }
  | { ok: false; kind: "refused"; code: string; message: string }
  | { ok: false; kind: "error"; error: unknown };

export async function refundPartOfFee(params: {
  adminId: string;
  tournamentId: string;
  registrationIds: string[];
  amountCents: number;
  note: string;
}): Promise<RefundPartResult> {
  const { data, error } = await supabaseAdmin.rpc("refund_part_of_fee", {
    p_admin_id: params.adminId,
    p_tournament_id: params.tournamentId,
    p_registration_ids: params.registrationIds,
    p_amount_cents: params.amountCents,
    p_note: params.note,
  });
  if (!error) {
    const result = data as { refunds: number; total_cents: number };
    return {
      ok: true,
      refunds: result.refunds,
      totalCents: result.total_cents,
    };
  }
  if (error.code === "P0002") return { ok: false, kind: "not_found" };
  if (error.message.startsWith("REFUND_FORBIDDEN")) {
    return { ok: false, kind: "forbidden" };
  }
  const refused = refusal(error.message);
  return refused
    ? { ok: false, kind: "refused", ...refused }
    : { ok: false, kind: "error", error };
}
