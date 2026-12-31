"use client";

import { useLocale, useTranslations } from "next-intl";
import IdentityDocumentFields from "@/components/IdentityDocumentFields";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import { errorAttributes } from "@/lib/forms/first-error";
import { countryName } from "@/lib/reference/countries";
import type {
  CompletableField,
  DetailsDraft,
  DetailsProblems,
  IdField,
} from "../_lib/details";

const inputClass =
  "border-border bg-bg-raised font-lato text-text-primary focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none";

interface Props {
  idPrefix: string;
  missing: CompletableField[];
  optional: IdField[];
  ratingCountry: string;
  playerName: string | null;
  draft: DetailsDraft;
  problems: DetailsProblems;
  noteId: string;
  onChange: (changes: Partial<DetailsDraft>) => void;
}

export default function DetailsFields({
  idPrefix,
  missing,
  optional,
  ratingCountry,
  playerName,
  draft,
  problems,
  noteId,
  onChange,
}: Props) {
  const t = useTranslations("Register.profile");
  const locale = useLocale();
  const tChess = useTranslations("Chess");
  const isOptional = (field: IdField) => optional.includes(field);
  const needs = (field: CompletableField) =>
    missing.includes(field) || (optional as string[]).includes(field);

  function textOf(
    field: Exclude<CompletableField, "identity_document">,
  ): string | null {
    const problem = problems[field];
    if (!problem) return null;
    if (problem === "genderRequired" || problem === "nationalityRequired") {
      return playerName ? t(`${problem}For`, { name: playerName }) : t(problem);
    }
    return t(problem);
  }
  const errorIdOf = (field: CompletableField) => `${idPrefix}-${field}-error`;
  const fieldError = (field: Parameters<typeof textOf>[0]) =>
    problems[field] && (
      <p
        id={errorIdOf(field)}
        className="font-lato -mt-2 text-sm text-red-400"
        role="alert"
      >
        {textOf(field)}
      </p>
    );

  const idInput = (field: IdField, label: string, example: string) =>
    needs(field) && (
      <>
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {isOptional(field) ? t("optionalField", { label }) : label}
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={draft[field]}
            onChange={(e) =>
              onChange({
                [field]: e.target.value.replace(/\D/g, "").slice(0, 10),
              })
            }
            placeholder={t("example", { example })}
            {...errorAttributes(errorIdOf(field), problems[field], noteId)}
            className={inputClass}
          />
        </label>
        {fieldError(field)}
        {isOptional(field) && (
          <p className="font-lato text-text-muted -mt-2 text-xs">
            {t("nationalRatingIdOptional")}
          </p>
        )}
      </>
    );

  return (
    <>
      {needs("gender") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("gender")}
          </span>
          <select
            value={draft.gender}
            onChange={(e) => onChange({ gender: e.target.value })}
            className={`${inputClass} cursor-pointer appearance-none`}
            {...errorAttributes(errorIdOf("gender"), problems.gender)}
          >
            <option value="">{t("select")}</option>
            <option value="male">{tChess("gender.male")}</option>
            <option value="female">{tChess("gender.female")}</option>
          </select>
        </label>
      )}
      {fieldError("gender")}

      {needs("date_of_birth") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("dateOfBirth")}
          </span>
          <input
            type="date"
            value={draft.date_of_birth}
            onChange={(e) => onChange({ date_of_birth: e.target.value })}
            className={inputClass}
            {...errorAttributes(
              errorIdOf("date_of_birth"),
              problems.date_of_birth,
            )}
          />
        </label>
      )}
      {fieldError("date_of_birth")}

      {needs("nationality") && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${idPrefix}-nationality`}
            className="font-lato text-text-secondary text-sm"
          >
            {t("nationality")}
          </label>
          <CountryDropdown
            id={`${idPrefix}-nationality`}
            defaultValue={draft.nationality || undefined}
            placeholder={
              playerName
                ? t("selectNationalityFor", { name: playerName })
                : t("selectNationality")
            }
            onChange={(country) => onChange({ nationality: country.alpha2 })}
            {...errorAttributes(errorIdOf("nationality"), problems.nationality)}
          />
        </div>
      )}
      {fieldError("nationality")}

      {needs("identity_document") && (
        <IdentityDocumentFields
          idPrefix={idPrefix}
          value={draft.identity}
          onChange={(identity) => onChange({ identity })}
          problem={problems.identity_document ?? null}
        />
      )}

      {idInput("fide_id", t("fideId"), "5834567")}
      {needs("national_rating_id") && (
        <dl className="flex flex-col gap-1 text-sm">
          <dt className="font-lato text-text-secondary">
            {t("nationalCountry")}
          </dt>
          <dd className="font-lato text-text-primary">
            {countryName(ratingCountry, locale)}
          </dd>
        </dl>
      )}
      {idInput("national_rating_id", t("nationalRatingId"), "12345")}
    </>
  );
}
