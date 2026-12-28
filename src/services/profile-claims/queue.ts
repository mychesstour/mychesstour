import { supabaseAdmin } from "@/services/supabase/admin";
import type { Database } from "@/services/supabase/database.types";
import type { IdType } from "@/lib/identity/document";

type Enums = Database["public"]["Enums"];

interface ClaimHistoryEntry {
  tournament_id: string;
  tournament_name: string;
  start_date: string | null;
  status: Enums["registration_status"];
  prize: string | null;
}

export interface ProfileClaim {
  id: string;
  status: Enums["approval_status"];
  created_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  claimant: {
    name: string;
    email: string;
    date_of_birth: string | null;
    created_at: string;
    account_closed: boolean;
  };
  profile: {
    id: string;
    name: string;
    date_of_birth: string | null;
    id_type: IdType | null;
    id_last4: string | null;
    created_at: string;
    has_guardian: boolean;
    history: ClaimHistoryEntry[];
  };
}

const fullName = (player: { first_name: string; last_name: string } | null) =>
  player ? `${player.first_name} ${player.last_name}` : "";

export async function loadProfileClaims(): Promise<ProfileClaim[]> {
  const { data, error } = await supabaseAdmin
    .from("profile_claim_requests")
    .select(
      `id, status, created_at, reviewed_at, review_note,
       claimant:users!user_id(email, created_at, deleted_at,
         player:players!user_id(first_name, last_name,
           details:player_details(date_of_birth))),
       profile:players!player_id(id, first_name, last_name, created_at,
         details:player_details(date_of_birth, id_type, id_last4),
         guardianships!dependent_player_id(status),
         registrations(status, tournament:tournaments!tournament_id(id, name, start_date)),
         prizes:tournament_prizes!winner(tournament_id, placement,
           category:tournament_prize_categories(name)))`,
    )
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error(`Failed to load profile claims: ${error.message}`);
  }

  return data.map(({ claimant, profile, ...request }) => {
    const prizes = new Map(
      profile.prizes.map((prize) => [
        prize.tournament_id,
        prize.placement === null
          ? prize.category.name
          : `${prize.category.name}, place ${prize.placement}`,
      ]),
    );
    return {
      ...request,
      claimant: {
        name: fullName(claimant.player),
        email: claimant.email,
        date_of_birth: claimant.player?.details?.date_of_birth ?? null,
        created_at: claimant.created_at,
        account_closed: claimant.deleted_at !== null,
      },
      profile: {
        id: profile.id,
        name: fullName(profile),
        date_of_birth: profile.details?.date_of_birth ?? null,
        id_type: profile.details?.id_type ?? null,
        id_last4: profile.details?.id_last4 ?? null,
        created_at: profile.created_at,
        has_guardian: profile.guardianships.some((g) => g.status === "active"),
        history: profile.registrations
          .map(({ status, tournament }) => ({
            tournament_id: tournament.id,
            tournament_name: tournament.name,
            start_date: tournament.start_date,
            status,
            prize: prizes.get(tournament.id) ?? null,
          }))
          .sort((a, b) =>
            (b.start_date ?? "").localeCompare(a.start_date ?? ""),
          ),
      },
    };
  });
}
