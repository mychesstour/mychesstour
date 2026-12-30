export const MCF_COUNTRY = "MY";
export const NATIONAL_RATING_ID_UNLISTED = "NATIONAL_RATING_ID_UNLISTED";

export function importsRatingList(country: string): boolean {
  return country === MCF_COUNTRY;
}
