export interface NationalRatingIdRow {
  country: string;
  national_rating_id: number;
  verified: boolean;
  current?: { rating?: number | null } | null;
}

export interface NationalRatingId {
  country: string;
  national_rating_id: number;
  verified: boolean;
  rating: number | null;
}

export interface NationalRatingIdChange {
  country: string;
  national_rating_id: number | null;
  accept_unlisted?: boolean;
}

export interface NationalColumns {
  national_rating_id: number | null;
  national_rating_verified: boolean;
  national_rating: number | null;
}

export function nationalRatingIdsOf(
  rows: NationalRatingIdRow[] | null | undefined,
): NationalRatingId[] {
  return (rows ?? [])
    .map(({ country, national_rating_id, verified, current }) => ({
      country,
      national_rating_id,
      verified,
      rating: current?.rating ?? null,
    }))
    .sort((a, b) => a.country.localeCompare(b.country));
}

export function nationalColumnsFor(
  rows: NationalRatingIdRow[] | null | undefined,
  country: string,
): NationalColumns {
  const row = rows?.find((each) => each.country === country);
  return {
    national_rating_id: row?.national_rating_id ?? null,
    national_rating_verified: row?.verified ?? false,
    national_rating: row?.current?.rating ?? null,
  };
}
