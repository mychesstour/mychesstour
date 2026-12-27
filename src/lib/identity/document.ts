import type messages from "@/i18n/messages/en.json";
import { normalizeCountryCode } from "@/lib/reference/countries";

export type IdType = "nric" | "passport";

export type IdentityProblem = keyof (typeof messages)["Identity"]["problems"];

export interface IdentityOnFile {
  id_type: IdType | null;
  id_last4: string | null;
}

export interface IdentityInput {
  id_type?: unknown;
  id_number?: unknown;
}

export interface IdentityDocument {
  id_type: IdType;
  country: string;
  number: string;
}

export interface IdentityHolder {
  date_of_birth: string | null;
  nationality: string | null;
}

export type IdentityCheck =
  | { ok: true; document: IdentityDocument }
  | { ok: false; problem: IdentityProblem };

const NRIC_COUNTRY = "MY";

function myKadProblem(
  number: string,
  dateOfBirth: string | null,
): IdentityProblem | null {
  if (!/^\d{12}$/.test(number)) return "myKadDigits";
  const birthDigits = dateOfBirth?.slice(2).replaceAll("-", "");
  return number.slice(0, 6) === birthDigits ? null : "myKadBirthDate";
}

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
  holder: IdentityHolder,
): IdentityCheck {
  const refuse = (problem: IdentityProblem): IdentityCheck => ({
    ok: false,
    problem,
  });
  const { id_type } = input;
  if (id_type !== "nric" && id_type !== "passport") return refuse("type");

  const country =
    id_type === "nric"
      ? NRIC_COUNTRY
      : normalizeCountryCode(holder.nationality);
  if (!country) return refuse("nationality");

  const number =
    typeof input.id_number === "string"
      ? normalizeIdNumber(input.id_number)
      : "";
  if (!number) return refuse("number");

  if (id_type === "nric") {
    const problem = myKadProblem(number, holder.date_of_birth);
    if (problem) return refuse(problem);
  } else {
    const { length } = Array.from(number);
    if (length < PASSPORT_LENGTH.min || length > PASSPORT_LENGTH.max)
      return refuse("passportLength");
  }

  return { ok: true, document: { id_type, country, number } };
}
