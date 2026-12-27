import { supabaseAdmin } from "@/services/supabase/admin";
import type { PublicPlayerProfile } from "@/app/[locale]/profile/types";
import { fideRatingOf, ratingColumnsOf } from "@/lib/fide/rating";
import { avatarUrl } from "@/lib/storage/avatar";
import { hasDeletedAccount } from "@/lib/profile/deleted-account";

// Whole-year age from a YYYY-MM-DD date of birth, or null when absent/invalid.
// Computed server-side so the raw date_of_birth never leaves this module.
function computeAge(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const birth = new Date(dob + "T00:00:00Z");
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - birth.getUTCMonth();
  if (
    monthDiff < 0 ||
    (monthDiff === 0 && now.getUTCDate() < birth.getUTCDate())
  ) {
    age--;
  }
  return age >= 0 ? age : null;
}

// Fetches the public-facing profile for a given player id. Returns null when the
// user does not exist so callers can render a 404. The email is never read;
// date_of_birth is read only to derive age and is never returned. Gender, age,
// and OKU status are always public — the OKU badge shows only when
// oku_verified says the player's OKU card was approved.
export async function getPublicProfile(
  playerId: string,
): Promise<PublicPlayerProfile | null> {
  const [{ data: profileData, error: profileError }, { count }] =
    await Promise.all([
      supabaseAdmin
        .from("players")
        .select(
          "id, first_name, last_name, gender, nationality, fide_id, national_rating_id, ...player_details(date_of_birth), oku_verified, avatar_path, account:users!user_id(deleted_at), fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title), mcf:current_mcf_rating(rating)",
        )
        .eq("id", playerId)
        .maybeSingle(),
      supabaseAdmin
        .from("active_registrations")
        .select("*", { count: "exact", head: true })
        .eq("player_id", playerId),
    ]);

  if (profileError || !profileData || hasDeletedAccount(profileData)) {
    return null;
  }

  const ratings = ratingColumnsOf(profileData);
  return {
    id: profileData.id,
    first_name: profileData.first_name,
    last_name: profileData.last_name,
    avatar_url: avatarUrl(profileData.avatar_path),
    gender: profileData?.gender ?? null,
    nationality: profileData?.nationality ?? null,
    age: computeAge(profileData?.date_of_birth),
    is_oku: profileData?.oku_verified === true,
    fide_id: profileData?.fide_id ?? null,
    fide_rating: fideRatingOf(ratings),
    title: ratings.title,
    national_rating_id: profileData?.national_rating_id ?? null,
    national_rating: ratings.national_rating,
    tournaments_joined: count ?? 0,
  };
}
