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
    standard_rating?: number | null;
    rapid_rating?: number | null;
    blitz_rating?: number | null;
    title?: ChessTitle | null;
  } | null;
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
  const fide = profile?.fide_name_verified === true ? profile.fide : null;
  return {
    title: fide?.title ?? null,
    fide_standard_rating: fide?.standard_rating ?? null,
    fide_rapid_rating: fide?.rapid_rating ?? null,
    fide_blitz_rating: fide?.blitz_rating ?? null,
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
