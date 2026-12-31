import { calculateAge } from "@/app/[locale]/tournaments/utils";
import type { IdentityFormValue } from "@/components/IdentityDocumentFields";
import {
  checkIdentityDocument,
  type IdentityProblem,
  lastFour,
} from "@/lib/identity/document";
import type { RequiredDetail } from "@/lib/profile/required-details";
import type { PlayerProfile } from "../types";

export type IdField = "fide_id" | "national_rating_id";

export type CompletableField = RequiredDetail | IdField;

export interface MissingDetails {
  missing: CompletableField[];
  optional: IdField[];
  dateOfBirth: string | null;
  nationality: string | null;
  ratingCountry: string;
}

export interface DetailsDraft {
  gender: string;
  date_of_birth: string;
  nationality: string;
  identity: IdentityFormValue;
  fide_id: string;
  national_rating_id: string;
  unlisted: Partial<Record<IdField, string>>;
}

export const EMPTY_DRAFT: DetailsDraft = {
  gender: "",
  date_of_birth: "",
  nationality: "",
  identity: { id_type: "", id_number: "" },
  fide_id: "",
  national_rating_id: "",
  unlisted: {},
};

export interface DetailsProblems {
  gender?: "genderRequired";
  date_of_birth?: "dobInvalid" | "dobFuture";
  nationality?: "nationalityRequired";
  identity_document?: IdentityProblem;
  fide_id?: "fideDigits";
  national_rating_id?: "nationalDigits";
}

export function fieldsToSave(
  details: MissingDetails,
  draft: DetailsDraft,
): CompletableField[] {
  return [
    ...details.missing,
    ...details.optional.filter((field) => draft[field] !== ""),
  ];
}

function readIdentity(details: MissingDetails, draft: DetailsDraft) {
  const needs = (field: CompletableField) => details.missing.includes(field);
  return checkIdentityDocument(draft.identity, {
    date_of_birth: needs("date_of_birth")
      ? draft.date_of_birth
      : details.dateOfBirth,
    nationality: needs("nationality") ? draft.nationality : details.nationality,
  });
}

function birthDateProblem(
  value: string,
): DetailsProblems["date_of_birth"] | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "dobInvalid";
  const date = new Date(value);
  const now = new Date();
  if (Number.isNaN(date.getTime()) || date > now) return "dobFuture";
  return calculateAge(date, now) > 120 ? "dobInvalid" : null;
}

export function findProblems(
  details: MissingDetails,
  draft: DetailsDraft,
): DetailsProblems {
  const needs = (field: CompletableField) =>
    fieldsToSave(details, draft).includes(field);
  const problems: DetailsProblems = {};
  if (needs("gender") && draft.gender !== "male" && draft.gender !== "female") {
    problems.gender = "genderRequired";
  }
  if (needs("date_of_birth")) {
    const problem = birthDateProblem(draft.date_of_birth);
    if (problem) problems.date_of_birth = problem;
  }
  if (needs("nationality") && !draft.nationality) {
    problems.nationality = "nationalityRequired";
  }
  if (needs("identity_document")) {
    const check = readIdentity(details, draft);
    const alreadyExplained =
      !check.ok &&
      ((check.problem === "myKadBirthDate" && problems.date_of_birth) ||
        (check.problem === "nationality" && problems.nationality));
    if (!check.ok && !alreadyExplained) {
      problems.identity_document = check.problem;
    }
  }
  if (needs("fide_id") && !/^\d+$/.test(draft.fide_id)) {
    problems.fide_id = "fideDigits";
  }
  if (needs("national_rating_id") && !/^\d+$/.test(draft.national_rating_id)) {
    problems.national_rating_id = "nationalDigits";
  }
  return problems;
}

export function acceptsUnlisted(
  details: MissingDetails,
  draft: DetailsDraft,
  field: IdField,
): boolean {
  return (
    fieldsToSave(details, draft).includes(field) &&
    draft[field] !== "" &&
    draft[field] === draft.unlisted[field]
  );
}

export function toProfileUpdate(
  details: MissingDetails,
  draft: DetailsDraft,
): { payload: Record<string, unknown>; updated: Partial<PlayerProfile> } {
  const needs = (field: CompletableField) =>
    fieldsToSave(details, draft).includes(field);
  const updated: Partial<PlayerProfile> = {};
  if (needs("gender")) updated.gender = draft.gender as "male" | "female";
  if (needs("date_of_birth")) updated.date_of_birth = draft.date_of_birth;
  if (needs("nationality")) updated.nationality = draft.nationality;
  if (needs("fide_id")) updated.fide_id = parseInt(draft.fide_id, 10);
  const payload: Record<string, unknown> = { ...updated };
  if (needs("national_rating_id")) {
    updated.national_rating_id = parseInt(draft.national_rating_id, 10);
    payload.national_rating_ids = [
      {
        country: details.ratingCountry,
        national_rating_id: updated.national_rating_id,
        ...(acceptsUnlisted(details, draft, "national_rating_id") && {
          accept_unlisted: true,
        }),
      },
    ];
  }
  if (acceptsUnlisted(details, draft, "fide_id")) {
    payload.accept_unlisted_fide_id = true;
  }
  if (needs("identity_document")) {
    Object.assign(payload, draft.identity);
    const check = readIdentity(details, draft);
    if (check.ok) updated.id_last4 = lastFour(check.document.number);
  }
  return { payload, updated };
}
