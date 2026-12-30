export interface NationalIdRow {
  country: string;
  national_id: number;
  verified: boolean;
  current?: { rating?: number | null } | null;
}

export interface NationalId {
  country: string;
  national_id: number;
  verified: boolean;
  rating: number | null;
}

export interface NationalIdChange {
  country: string;
  national_id: number | null;
  accept_unlisted?: boolean;
}

export interface NationalColumns {
  national_id: number | null;
  national_id_verified: boolean;
  national_rating: number | null;
}

export function nationalIdsOf(
  rows: NationalIdRow[] | null | undefined,
): NationalId[] {
  return (rows ?? [])
    .map(({ country, national_id, verified, current }) => ({
      country,
      national_id,
      verified,
      rating: current?.rating ?? null,
    }))
    .sort((a, b) => a.country.localeCompare(b.country));
}

export function nationalColumnsFor(
  rows: NationalIdRow[] | null | undefined,
  country: string,
): NationalColumns {
  const row = rows?.find((each) => each.country === country);
  return {
    national_id: row?.national_id ?? null,
    national_id_verified: row?.verified ?? false,
    national_rating: row?.current?.rating ?? null,
  };
}
