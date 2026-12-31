import { supabaseAdmin } from "@/services/supabase/admin";
import { loadChargedBackIds } from "./charged-back";
import { runWithAuditContext } from "@/services/supabase/audit-context";
import {
  fideNameVerified,
  fideRatingOf,
  ratingColumnsOf,
  type FideRatings,
} from "@/lib/fide/rating";
import { nationalColumnsFor } from "@/lib/national-ratings/ids";

export interface RosterEntry {
  index: number;
  registration_id: string;
  player_id: string | null;
  first_name: string | null;
  last_name: string | null;
  mct_id: string | null;
  title: string | null;
  gender: "male" | "female" | null;
  date_of_birth: string | null;
  nationality: string | null;
  is_oku: boolean;
  fide_id: number | null;
  fide_rating_verified: boolean;
  fide_federation: string | null;
  fide_rating: number | null;
  national_rating_id: number | null;
  national_rating_verified: boolean;
  national_rating: number | null;
  tier: string;
  status: string;
  charged_back: boolean;
  dispute_lost: boolean;
  registered_at: string;
}

export type RosterResult =
  | { ok: true; entries: RosterEntry[] }
  | { ok: false; context: string; error: unknown };

const ROSTER_STATUSES = ["confirmed", "pending_payment"] as const;

export function pickFideRating(
  ratings: FideRatings | null | undefined,
  formatType: string | null | undefined,
): number | null {
  if (!ratings) return null;
  if (formatType === "blitz") {
    return ratings.blitz ?? ratings.rapid ?? ratings.standard ?? null;
  }
  if (formatType === "rapid") {
    return ratings.rapid ?? ratings.standard ?? null;
  }
  return ratings.standard ?? null;
}

export async function loadRoster(
  tournamentId: string,
  formatType: string | null | undefined,
  ratingCountry: string,
): Promise<RosterResult> {
  const { error: expireErr } = await runWithAuditContext(
    "payment.expire-stale",
    () =>
      supabaseAdmin.rpc("expire_stale_pending_payments", {
        p_tournament_id: tournamentId,
      }),
  );
  if (expireErr) {
    console.warn(
      "expire_stale_pending_payments failed (continuing):",
      expireErr,
    );
  }

  const chargedBack = await loadChargedBackIds([tournamentId]);
  if (chargedBack.error) {
    return {
      ok: false,
      context: "charged_back_registrations",
      error: chargedBack.error,
    };
  }

  const { data: regs, error: regErr } = await supabaseAdmin
    .from("registrations")
    .select(
      "id, player_id, status, created_at, confirmed_at, fee:tournament_entry_fees!registrations_tournament_id_entry_fee_id_fkey(tier), player:players!player_id(first_name, last_name, mct_id, gender, ...player_details(date_of_birth), nationality, oku_verified, fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified, current:current_national_rating(rating)), fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title, federation))",
    )
    .eq("tournament_id", tournamentId)
    .in("status", [...ROSTER_STATUSES])
    .order("confirmed_at", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (regErr) {
    return { ok: false, context: "registrations", error: regErr };
  }

  const entries = (regs ?? []).map((reg, idx): RosterEntry => {
    const p = reg.player;
    const ratings = ratingColumnsOf(p);
    return {
      index: idx + 1,
      registration_id: reg.id,
      player_id: reg.player_id,
      first_name: p?.first_name ?? null,
      last_name: p?.last_name ?? null,
      mct_id: p?.mct_id ?? null,
      title: ratings.title,
      gender: p?.gender ?? null,
      date_of_birth: p?.date_of_birth ?? null,
      nationality: p?.nationality ?? null,
      is_oku: p?.oku_verified === true,
      fide_id: p?.fide_id ?? null,
      fide_rating_verified: p?.fide_rating_verified === true,
      fide_federation:
        p?.fide_rating_verified && fideNameVerified(p)
          ? (p.fide_player?.federation ?? null)
          : null,
      fide_rating: pickFideRating(fideRatingOf(ratings), formatType),
      ...nationalColumnsFor(p?.national_rating_ids, ratingCountry),
      tier: reg.fee.tier,
      status: reg.status,
      charged_back: chargedBack.ids.has(reg.id),
      dispute_lost: chargedBack.lostIds.has(reg.id),
      registered_at: reg.confirmed_at ?? reg.created_at,
    };
  });

  return { ok: true, entries };
}

export function rosterDisplayName(entry: RosterEntry): string {
  const name = [entry.first_name, entry.last_name]
    .filter((part) => part && part.trim())
    .join(" ");
  return name || "Unknown";
}
