import type { Database } from "@/services/supabase/database.types";
import { matchesFideName } from "@/lib/fide/name";

type ChessTitle = Database["public"]["Enums"]["chess_title"];

export interface FideRatingColumns {
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  fide_blitz_rating: number | null;
}

export interface RatingColumns extends FideRatingColumns {
  title: ChessTitle | null;
  national_rating: number | null;
}

export interface RatedProfile {
  first_name?: string | null;
  last_name?: string | null;
  fide_rating_verified: boolean;
  fide?: {
    standard?: number | null;
    rapid?: number | null;
    blitz?: number | null;
  } | null;
  fide_player?: { name?: string | null; title?: ChessTitle | null } | null;
  mcf?: { rating?: number | null } | null;
}

export interface FideRatings {
  standard: number | null;
  rapid: number | null;
  blitz: number | null;
}

export function fideNameVerified(
  profile: RatedProfile | null | undefined,
): boolean | null {
  const fideName = profile?.fide_player?.name;
  if (!fideName) return null;
  return matchesFideName(
    profile.first_name ?? "",
    profile.last_name ?? "",
    fideName,
  );
}

export function ratingColumnsOf(
  profile: RatedProfile | null | undefined,
): RatingColumns {
  const verified =
    profile?.fide_rating_verified === true &&
    fideNameVerified(profile) === true;
  const fide = verified ? profile?.fide : null;
  return {
    title: (verified ? profile?.fide_player?.title : null) ?? null,
    fide_standard_rating: fide?.standard ?? null,
    fide_rapid_rating: fide?.rapid ?? null,
    fide_blitz_rating: fide?.blitz ?? null,
    national_rating: profile?.mcf?.rating ?? null,
  };
}

export function fideRatingOf(
  row: Partial<FideRatingColumns> | null | undefined,
): FideRatings | null {
  const standard = row?.fide_standard_rating ?? null;
  const rapid = row?.fide_rapid_rating ?? null;
  const blitz = row?.fide_blitz_rating ?? null;
  if (standard == null && rapid == null && blitz == null) return null;
  return { standard, rapid, blitz };
}
