import type messages from "@/i18n/messages/en.json";
import { normalizeCountryCode } from "@/lib/reference/countries";

export type IdType = "nric" | "passport";

export type IdentityProblem = keyof (typeof messages)["Identity"]["problems"];

export interface IdentityOnFile {
  id_type: IdType | null;
  id_country: string | null;
  id_last4: string | null;
}

export interface IdentityInput {
  id_type?: unknown;
  id_country?: unknown;
  id_number?: unknown;
}

export interface IdentityDocument {
  id_type: IdType;
  id_country: string;
  number: string;
}

export type IdentityCheck =
  | { ok: true; document: IdentityDocument }
  | { ok: false; problem: IdentityProblem };

type NationalIdRule = (
  number: string,
  dateOfBirth: string | null,
) => IdentityProblem | null;

const NATIONAL_ID_RULES: Readonly<Record<string, NationalIdRule>> = {
  MY: (number, dateOfBirth) => {
    if (!/^\d{12}$/.test(number)) return "myKadDigits";
    const birthDigits = dateOfBirth?.slice(2).replaceAll("-", "");
    return number.slice(0, 6) === birthDigits ? null : "myKadBirthDate";
  },
};

export const NATIONAL_ID_COUNTRIES = Object.keys(NATIONAL_ID_RULES);

const PASSPORT_LENGTH = { min: 5, max: 20 } as const;

export function normalizeIdNumber(value: string): string {
  return value
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function lastFour(number: string): string {
  return Array.from(number).slice(-4).join("");
}

export function checkIdentityDocument(
  input: IdentityInput,
  dateOfBirth: string | null,
): IdentityCheck {
  const refuse = (problem: IdentityProblem): IdentityCheck => ({
    ok: false,
    problem,
  });
  const { id_type } = input;
  if (id_type !== "nric" && id_type !== "passport") return refuse("type");

  const id_country = normalizeCountryCode(input.id_country);
  if (!id_country) return refuse("country");

  const number =
    typeof input.id_number === "string"
      ? normalizeIdNumber(input.id_number)
      : "";
  if (!number) return refuse("number");

  if (id_type === "nric") {
    if (!Object.hasOwn(NATIONAL_ID_RULES, id_country))
      return refuse("nationalIdCountry");
    const problem = NATIONAL_ID_RULES[id_country](number, dateOfBirth);
    if (problem) return refuse(problem);
  } else {
    const { length } = Array.from(number);
    if (length < PASSPORT_LENGTH.min || length > PASSPORT_LENGTH.max)
      return refuse("passportLength");
  }

  return { ok: true, document: { id_type, id_country, number } };
}
