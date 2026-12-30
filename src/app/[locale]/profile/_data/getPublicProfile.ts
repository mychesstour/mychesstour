import { createAnonClient } from "@/services/supabase/anon";
import type { PublicPlayerProfile } from "@/app/[locale]/profile/types";
import { fideRatingOf, ratingColumnsOf } from "@/lib/fide/rating";
import { nationalIdsOf } from "@/lib/national-ratings/ids";
import { avatarUrl } from "@/lib/storage/avatar";

export async function getPublicProfile(
  playerId: string,
): Promise<PublicPlayerProfile | null> {
  const supabase = createAnonClient();
  const [{ data: profileData, error: profileError }, { data: facts }] =
    await Promise.all([
      supabase
        .from("players")
        .select(
          "id, first_name, last_name, gender, nationality, fide_id, fide_rating_verified, national_ids:player_national_ids(country, national_id, verified, current:current_national_rating(rating)), avatar_path, fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title)",
        )
        .eq("id", playerId)
        .maybeSingle(),
      supabase
        .rpc("public_player_facts", { p_player_id: playerId })
        .maybeSingle(),
    ]);

  if (profileError || !profileData) return null;

  const ratings = ratingColumnsOf(profileData);
  return {
    id: profileData.id,
    first_name: profileData.first_name,
    last_name: profileData.last_name,
    avatar_url: avatarUrl(profileData.avatar_path),
    gender: profileData?.gender ?? null,
    nationality: profileData?.nationality ?? null,
    age: facts?.age ?? null,
    fide_id: profileData.fide_rating_verified ? profileData.fide_id : null,
    fide_rating: fideRatingOf(ratings),
    title: ratings.title,
    national_ids: nationalIdsOf(profileData.national_ids).filter(
      ({ verified }) => verified,
    ),
    tournaments_joined: facts?.tournaments_joined ?? 0,
  };
}
