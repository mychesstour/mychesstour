import { createClient } from "@/services/supabase/server";
import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import type { RegistrationRow } from "../types";
import {
  resolveCheckoutState,
  resolvePaymentState,
  type PaymentState,
} from "./resolvePaymentState";
import { resolveReturnParticipant } from "./participant";
import { lookupAppPlayerId } from "@/services/supabase/identity";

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
  const supabase = await createClient();
  const { data } = await supabase
    .from("players")
    .select("id, first_name")
    .in("id", ids);
  return new Map((data ?? []).map((p) => [p.id, p.first_name]));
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
      const selfPlayerId = await lookupAppPlayerId(callerId);
      const others = resolved.registrations.flatMap((r) =>
        r.player_id && r.player_id !== selfPlayerId ? [r.player_id] : [],
      );
      const names = await firstNames(others);
      return {
        state: resolved.state,
        players: resolved.registrations.map((registration) => {
          const isSelf = registration.player_id === selfPlayerId;
          return {
            id: registration.player_id ?? "",
            firstName: isSelf
              ? ""
              : (names.get(registration.player_id ?? "") ?? ""),
            isSelf,
            registration,
          };
        }),
      };
    }
    return { state: "none", players: [] };
  }

  const participant = await resolveReturnParticipant(
    callerId,
    single(query.participant),
  );
  if (!participant) return { state: "none", players: [] };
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
