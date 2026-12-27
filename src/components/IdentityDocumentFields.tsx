"use client";

import { useTranslations } from "next-intl";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import {
  NATIONAL_ID_COUNTRIES,
  type IdType,
  type IdentityOnFile,
  type IdentityProblem,
} from "@/lib/identity/document";
import { countryName } from "@/lib/reference/countries";

export interface IdentityFormValue {
  id_type: IdType | "";
  id_country: string;
  id_number: string;
}

export const EMPTY_IDENTITY: IdentityFormValue = {
  id_type: "",
  id_country: "",
  id_number: "",
};

const ID_TYPES: IdType[] = ["nric", "passport"];

export function useIdentityLabel(): (document: IdentityOnFile) => string {
  const t = useTranslations("Identity");
  return ({ id_type, id_country, id_last4 }) =>
    id_type && id_last4
      ? t("onFile", {
          type: id_type,
          country: countryName(id_country) ?? "",
          last4: id_last4,
        })
      : "";
}

interface Props {
  idPrefix: string;
  value: IdentityFormValue;
  onChange: (value: IdentityFormValue) => void;
  problem?: IdentityProblem | null;
  optional?: boolean;
}

export default function IdentityDocumentFields({
  idPrefix,
  value,
  onChange,
  problem = null,
  optional = false,
}: Props) {
  const t = useTranslations("Identity");
  const typeId = `${idPrefix}-id-type`;
  const countryId = `${idPrefix}-id-country`;
  const numberId = `${idPrefix}-id-number`;
  const hintId = `${idPrefix}-id-hint`;
  const errorId = `${idPrefix}-id-error`;
  const describedBy = problem ? `${errorId} ${hintId}` : hintId;

  function chooseType(id_type: IdType | "") {
    onChange({
      id_type,
      id_country: id_type === "nric" ? NATIONAL_ID_COUNTRIES[0] : "",
      id_number: "",
    });
  }

  return (
    <div>
      <div className="form-group">
        <div className="label-row">
          <label className="input-label" htmlFor={typeId}>
            {t("document")}
          </label>
          {optional && <span className="label-optional">{t("optional")}</span>}
        </div>
        <select
          id={typeId}
          className={`input ${problem === "type" ? "input-error" : ""}`}
          value={value.id_type}
          onChange={(e) => chooseType(e.target.value as IdType | "")}
          aria-invalid={problem === "type"}
          aria-describedby={describedBy}
        >
          <option value="">{t("select")}</option>
          {ID_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`types.${type}`)}
            </option>
          ))}
        </select>
      </div>

      {value.id_type === "passport" && (
        <div className="form-group">
          <div className="label-row">
            <label className="input-label" htmlFor={countryId}>
              {t("country")}
            </label>
          </div>
          <CountryDropdown
            id={countryId}
            placeholder={t("selectCountry")}
            defaultValue={value.id_country || undefined}
            onChange={(c) => onChange({ ...value, id_country: c.alpha2 })}
          />
        </div>
      )}

      {value.id_type && (
        <div className="form-group">
          <div className="label-row">
            <label className="input-label" htmlFor={numberId}>
              {t(`numbers.${value.id_type}`)}
            </label>
          </div>
          <input
            id={numberId}
            className={`input ${problem && problem !== "type" && problem !== "country" ? "input-error" : ""}`}
            inputMode={value.id_type === "nric" ? "numeric" : "text"}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            value={value.id_number}
            onChange={(e) => onChange({ ...value, id_number: e.target.value })}
            aria-invalid={
              problem !== null && problem !== "type" && problem !== "country"
            }
            aria-describedby={describedBy}
          />
        </div>
      )}

      {problem && (
        <p id={errorId} className="input-hint error mb-2">
          {t(`problems.${problem}`)}
        </p>
      )}
      <p id={hintId} className="input-hint mb-4">
        {t("hint")}
      </p>
    </div>
  );
}
