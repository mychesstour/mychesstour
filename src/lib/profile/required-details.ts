export type RequiredDetail =
  | "date_of_birth"
  | "gender"
  | "nationality"
  | "identity_document";

export interface RequiredDetailColumns {
  date_of_birth: string | null;
  gender: string | null;
  nationality: string | null;
  id_last4: string | null;
}

const COLUMN_OF: Readonly<Record<RequiredDetail, keyof RequiredDetailColumns>> =
  {
    date_of_birth: "date_of_birth",
    gender: "gender",
    nationality: "nationality",
    identity_document: "id_last4",
  };

const REQUIRED_DETAILS = Object.keys(COLUMN_OF) as RequiredDetail[];

export function missingRequiredDetails(
  profile: RequiredDetailColumns | null,
): RequiredDetail[] {
  return REQUIRED_DETAILS.filter((detail) => !profile?.[COLUMN_OF[detail]]);
}
