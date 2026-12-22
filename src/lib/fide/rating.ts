import type { Database } from "@/services/supabase/database.types";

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
  fide_name_verified?: boolean | null;
  fide?: {
    standard?: number | null;
    rapid?: number | null;
    blitz?: number | null;
  } | null;
  fide_player?: { title?: ChessTitle | null } | null;
  mcf?: { rating?: number | null } | null;
}

export interface FideRatings {
  standard: number | null;
  rapid: number | null;
  blitz: number | null;
}

export function ratingColumnsOf(
  profile: RatedProfile | null | undefined,
): RatingColumns {
  const verified = profile?.fide_name_verified === true;
  const fide = verified ? profile.fide : null;
  return {
    title: (verified ? profile.fide_player?.title : null) ?? null,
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
