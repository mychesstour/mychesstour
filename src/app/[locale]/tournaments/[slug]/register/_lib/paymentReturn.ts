import { supabaseAdmin } from "@/services/supabase/admin";
import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import type { RegistrationRow } from "../types";
import {
  resolveCheckoutState,
  resolvePaymentState,
  type PaymentState,
} from "./resolvePaymentState";
import { resolveReturnParticipant } from "./participant";

export interface ReturnPlayer {
  id: string;
  firstName: string;
  isSelf: boolean;
  registration: RegistrationRow | null;
}

export interface PaymentReturn {
  state: PaymentState;
  players: ReturnPlayer[];
}

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

async function firstNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data } = await supabaseAdmin
    .from("users")
    .select("id, first_name")
    .in("id", ids);
  return new Map(
    ((data ?? []) as { id: string; first_name: string | null }[]).map((u) => [
      u.id,
      u.first_name || "This player",
    ]),
  );
}

export async function loadPaymentReturn(
  tournamentId: string,
  callerId: string,
  query: {
    checkout?: string | string[];
    participant?: string | string[];
  },
): Promise<PaymentReturn> {
  const checkoutId = single(query.checkout);
  if (checkoutId && UUID_RE.test(checkoutId)) {
    const resolved = await resolveCheckoutState(checkoutId, callerId);
    if (resolved.tournamentId === tournamentId) {
      const names = await firstNames(
        resolved.registrations
          .map((r) => r.user_id)
          .filter((id) => id !== callerId),
      );
      return {
        state: resolved.state,
        players: resolved.registrations.map((registration) => ({
          id: registration.user_id,
          firstName:
            registration.user_id === callerId
              ? "You"
              : (names.get(registration.user_id) ?? "This player"),
          isSelf: registration.user_id === callerId,
          registration,
        })),
      };
    }
    return { state: "none", players: [] };
  }

  const participant = await resolveReturnParticipant(
    callerId,
    single(query.participant),
  );
  const { state, registration } = await resolvePaymentState(
    tournamentId,
    participant.id,
    callerId,
  );
  return {
    state,
    players: [
      {
        id: participant.id,
        firstName: participant.firstName,
        isSelf: participant.isSelf,
        registration,
      },
    ],
  };
}
