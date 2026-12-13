export interface FideRatingColumns {
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  fide_blitz_rating: number | null;
}

export interface FideRatings {
  standard: number | null;
  rapid: number | null;
  blitz: number | null;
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
