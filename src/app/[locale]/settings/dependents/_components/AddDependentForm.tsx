"use client";

import { useTranslations } from "next-intl";
import TitledCard from "@/components/TitledCard";
import type messages from "@/i18n/messages/en.json";
import { Link } from "@/i18n/navigation";
import { useEffect, useRef, useState } from "react";
import IdentityDocumentFields, {
  EMPTY_IDENTITY,
  type IdentityFormValue,
} from "@/components/IdentityDocumentFields";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { FORM_ERROR, useShowFirstError } from "@/lib/forms/first-error";
import {
  checkIdentityDocument,
  type IdentityProblem,
} from "@/lib/identity/document";
import { getTodayInTimeZone } from "@/lib/tournaments/datetime";
import {
  ADULT_HELPER_RELATIONSHIPS,
  CONTACT_EMAIL_RE,
  MAX_DEPENDENT_NAME_LENGTH,
  MINOR_RELATIONSHIPS,
  type GuardianshipBasis,
  type GuardianshipRelationship,
} from "@/lib/guardianship/dependent-options";
import {
  createDependent,
  useApiErrorText,
  type CreatedDependent,
} from "./dependents-api";

const BASIS_CHOICES = [
  { value: "minor", label: "minorLabel", hint: "minorHint" },
  { value: "authorised", label: "authorisedLabel", hint: "authorisedHint" },
] as const satisfies readonly {
  value: GuardianshipBasis;
  label: string;
  hint: string;
}[];

type ErrorKey = keyof (typeof messages)["Dependents"]["add"]["errors"];

interface FormState {
  basis: GuardianshipBasis | null;
  relationship: GuardianshipRelationship | "";
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  identity: IdentityFormValue;
  gender: "male" | "female" | "";
  nationality: string;
  contactEmail: string;
  acceptTerms: boolean;
  authorisedByPlayer: boolean;
}

const EMPTY: FormState = {
  basis: null,
  relationship: "",
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  identity: EMPTY_IDENTITY,
  gender: "",
  nationality: "",
  contactEmail: "",
  acceptTerms: false,
  authorisedByPlayer: false,
};

type FieldErrors = Partial<
  Record<
    | "relationship"
    | "firstName"
    | "lastName"
    | "dateOfBirth"
    | "gender"
    | "nationality"
    | "contactEmail"
    | "acceptTerms"
    | "authorisedByPlayer",
    ErrorKey
  >
>;

function relationshipsFor(
  basis: GuardianshipBasis,
): readonly GuardianshipRelationship[] {
  return basis === "minor" ? MINOR_RELATIONSHIPS : ADULT_HELPER_RELATIONSHIPS;
}

function validate(form: FormState): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.relationship) errors.relationship = "relationship";
  for (const key of ["firstName", "lastName"] as const) {
    const value = form[key].trim();
    if (!value) errors[key] = `${key}Required`;
    else if (value.length > MAX_DEPENDENT_NAME_LENGTH)
      errors[key] = `${key}TooLong`;
  }
  if (!form.dateOfBirth) {
    errors.dateOfBirth = "dobRequired";
  } else if (form.dateOfBirth > getTodayInTimeZone()) {
    errors.dateOfBirth = "dobFuture";
  } else if (form.basis === "minor" && !isUnderAdultAge(form.dateOfBirth)) {
    errors.dateOfBirth = "dobAdult";
  } else if (form.basis === "authorised" && isUnderAdultAge(form.dateOfBirth)) {
    errors.dateOfBirth = "dobMinor";
  }
  if (!form.gender) errors.gender = "genderRequired";
  if (!form.nationality) errors.nationality = "nationalityRequired";
  if (
    form.basis === "authorised" &&
    form.contactEmail.trim() &&
    !CONTACT_EMAIL_RE.test(form.contactEmail.trim())
  ) {
    errors.contactEmail = "contactEmail";
  }
  if (!form.acceptTerms) errors.acceptTerms = "acceptTerms";
  if (form.basis === "authorised" && !form.authorisedByPlayer) {
    errors.authorisedByPlayer = "authorisedByPlayer";
  }
  return errors;
}

function identityProblemOf(form: FormState): IdentityProblem | null {
  const check = checkIdentityDocument(form.identity, {
    date_of_birth: form.dateOfBirth || null,
    nationality: form.nationality || null,
  });
  if (check.ok || check.problem === "nationality") return null;
  return check.problem === "myKadBirthDate" && !form.dateOfBirth
    ? null
    : check.problem;
}

function buildBody(form: FormState): Record<string, unknown> {
  const adult = form.basis === "authorised";
  return {
    basis: form.basis,
    relationship: form.relationship,
    first_name: form.firstName.trim(),
    last_name: form.lastName.trim(),
    date_of_birth: form.dateOfBirth,
    ...form.identity,
    gender: form.gender,
    nationality: form.nationality,
    contact_email: adult ? form.contactEmail.trim() || null : null,
    accept_terms: form.acceptTerms,
    ...(adult ? { authorised_by_player: form.authorisedByPlayer } : {}),
  };
}

function FieldError({
  id,
  message,
  className = "",
}: {
  id: string;
  message?: ErrorKey;
  className?: string;
}) {
  const t = useTranslations("Dependents.add.errors");
  if (!message) return null;
  return (
    <p id={id} className={`input-hint error ${className}`.trim()}>
      {t(message, { max: MAX_DEPENDENT_NAME_LENGTH })}
    </p>
  );
}

export default function AddDependentForm({
  onAdded,
  onCancel,
}: {
  onAdded: (dependent: CreatedDependent) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Dependents");
  const tGender = useTranslations("Chess.gender");
  const apiErrorText = useApiErrorText();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [identityProblem, setIdentityProblem] =
    useState<IdentityProblem | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const legendRef = useRef<HTMLLegendElement>(null);
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();
  const hasFieldErrors =
    Object.keys(errors).length > 0 || identityProblem !== null;

  useEffect(() => {
    legendRef.current?.focus();
  }, []);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function chooseBasis(basis: GuardianshipBasis) {
    setForm((f) => ({
      ...f,
      basis,
      relationship:
        f.relationship && relationshipsFor(basis).includes(f.relationship)
          ? f.relationship
          : "",
      authorisedByPlayer: false,
    }));
    setErrors({});
    setIdentityProblem(null);
    setSubmitError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = validate(form);
    const badIdentity = identityProblemOf(form);
    setErrors(found);
    setIdentityProblem(badIdentity);
    if (Object.keys(found).length > 0 || badIdentity) {
      setSubmitError(null);
      showFirstError();
      return;
    }
    setSaving(true);
    setSubmitError(null);
    const result = await createDependent(buildBody(form));
    setSaving(false);
    if (result.ok) {
      onAdded(result.data);
    } else {
      setSubmitError(apiErrorText(result));
      showFirstError();
    }
  }

  const playerName = form.firstName.trim() || t("add.thisPlayer");
  const isMinor = form.basis === "minor";
  const isAdult = form.basis === "authorised";
  const describedBy = (field: keyof FieldErrors, hint?: string) =>
    [errors[field] ? `${field}-error` : null, hint].filter(Boolean).join(" ") ||
    undefined;

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      noValidate
      aria-labelledby="add-dependent-heading"
    >
      <TitledCard title={t("add.heading")} titleId="add-dependent-heading">
        {hasFieldErrors && (
          <div className="error-banner" role="alert">
            <p className="error-text">{t("add.fixFields")}</p>
          </div>
        )}
        {submitError && (
          <div {...FORM_ERROR} className="error-banner" role="alert">
            <p className="error-text">{submitError}</p>
          </div>
        )}

        <fieldset className="form-group">
          <legend
            ref={legendRef}
            tabIndex={-1}
            className="input-label mb-2 outline-none"
          >
            {t("add.who")}
          </legend>
          <div className="flex flex-col gap-3">
            {BASIS_CHOICES.map((choice) => (
              <label
                key={choice.value}
                className={`border-border flex cursor-pointer items-start gap-3 rounded-md border p-3 ${form.basis === choice.value ? "border-gold-bright bg-int-gold-bg" : ""}`}
              >
                <input
                  type="radio"
                  name="basis"
                  value={choice.value}
                  checked={form.basis === choice.value}
                  onChange={() => chooseBasis(choice.value)}
                  aria-describedby={`basis-${choice.value}-hint`}
                  className="mt-1"
                />
                <span>
                  <span className="font-lato text-text-primary block text-sm">
                    {t(`add.${choice.label}`)}
                  </span>
                  <span
                    id={`basis-${choice.value}-hint`}
                    className="font-lato text-text-muted block text-xs"
                  >
                    {t(`add.${choice.hint}`)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {form.basis && (
          <>
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="dep-relationship">
                  {t("add.youAreTheir")}
                </label>
              </div>
              <select
                id="dep-relationship"
                className={`input ${errors.relationship ? "input-error" : ""}`}
                value={form.relationship}
                onChange={(e) =>
                  set(
                    "relationship",
                    e.target.value as GuardianshipRelationship | "",
                  )
                }
                aria-invalid={Boolean(errors.relationship)}
                aria-describedby={describedBy("relationship")}
              >
                <option value="">{t("select")}</option>
                {relationshipsFor(form.basis).map((value) => (
                  <option key={value} value={value}>
                    {t(`relationship.${value}`)}
                  </option>
                ))}
              </select>
              <FieldError
                id="relationship-error"
                message={errors.relationship}
              />
            </div>

            <div className="input-row">
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dep-first-name">
                    {t("add.firstName")}
                  </label>
                </div>
                <input
                  id="dep-first-name"
                  className={`input ${errors.firstName ? "input-error" : ""}`}
                  value={form.firstName}
                  onChange={(e) => set("firstName", e.target.value)}
                  maxLength={MAX_DEPENDENT_NAME_LENGTH}
                  autoComplete="off"
                  aria-invalid={Boolean(errors.firstName)}
                  aria-describedby={describedBy("firstName", "dep-name-hint")}
                />
                <FieldError id="firstName-error" message={errors.firstName} />
              </div>
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dep-last-name">
                    {t("add.lastName")}
                  </label>
                </div>
                <input
                  id="dep-last-name"
                  className={`input ${errors.lastName ? "input-error" : ""}`}
                  value={form.lastName}
                  onChange={(e) => set("lastName", e.target.value)}
                  maxLength={MAX_DEPENDENT_NAME_LENGTH}
                  autoComplete="off"
                  aria-invalid={Boolean(errors.lastName)}
                  aria-describedby={describedBy("lastName", "dep-name-hint")}
                />
                <FieldError id="lastName-error" message={errors.lastName} />
              </div>
            </div>
            <p id="dep-name-hint" className="input-hint -mt-2 mb-4">
              {t("add.nameHint")}
            </p>

            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="dep-dob">
                  {t("dateOfBirth")}
                </label>
              </div>
              <input
                id="dep-dob"
                type="date"
                className={`input ${errors.dateOfBirth ? "input-error" : ""}`}
                value={form.dateOfBirth}
                max={getTodayInTimeZone()}
                onChange={(e) => set("dateOfBirth", e.target.value)}
                aria-invalid={Boolean(errors.dateOfBirth)}
                aria-describedby={describedBy("dateOfBirth", "dep-dob-hint")}
              />
              <p id="dep-dob-hint" className="input-hint">
                {t("add.dobHint")}
              </p>
              <FieldError id="dateOfBirth-error" message={errors.dateOfBirth} />
            </div>

            <div className="input-row">
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dep-gender">
                    {t("gender")}
                  </label>
                </div>
                <select
                  id="dep-gender"
                  className={`input ${errors.gender ? "input-error" : ""}`}
                  value={form.gender}
                  onChange={(e) =>
                    set("gender", e.target.value as FormState["gender"])
                  }
                  aria-invalid={Boolean(errors.gender)}
                  aria-describedby={describedBy("gender")}
                >
                  <option value="">{t("select")}</option>
                  <option value="male">{tGender("male")}</option>
                  <option value="female">{tGender("female")}</option>
                </select>
                <FieldError id="gender-error" message={errors.gender} />
              </div>
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dep-nationality">
                    {t("nationality")}
                  </label>
                </div>
                <CountryDropdown
                  id="dep-nationality"
                  placeholder={t("selectCountry")}
                  onChange={(c) => set("nationality", c.alpha2)}
                  aria-invalid={Boolean(errors.nationality)}
                  aria-describedby={describedBy("nationality")}
                />
                <FieldError
                  id="nationality-error"
                  message={errors.nationality}
                />
              </div>
            </div>

            <IdentityDocumentFields
              idPrefix="dep"
              value={form.identity}
              onChange={(identity) => set("identity", identity)}
              problem={identityProblem}
            />

            {isAdult && (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dep-contact-email">
                    {t("theirEmail")}
                  </label>
                  <span className="label-optional">{t("add.optional")}</span>
                </div>
                <input
                  id="dep-contact-email"
                  type="email"
                  className={`input ${errors.contactEmail ? "input-error" : ""}`}
                  value={form.contactEmail}
                  onChange={(e) => set("contactEmail", e.target.value)}
                  autoComplete="off"
                  aria-invalid={Boolean(errors.contactEmail)}
                  aria-describedby={describedBy(
                    "contactEmail",
                    "dep-contact-email-hint",
                  )}
                />
                <p id="dep-contact-email-hint" className="input-hint">
                  {t("add.contactEmailHint")}
                </p>
                <FieldError
                  id="contactEmail-error"
                  message={errors.contactEmail}
                />
              </div>
            )}

            {isAdult && (
              <div className="check-row">
                <input
                  id="dep-authorised"
                  type="checkbox"
                  className="checkbox"
                  checked={form.authorisedByPlayer}
                  onChange={(e) => set("authorisedByPlayer", e.target.checked)}
                  aria-invalid={Boolean(errors.authorisedByPlayer)}
                  aria-describedby={describedBy("authorisedByPlayer")}
                />
                <label
                  className={`check-label ${errors.authorisedByPlayer ? "mb-0" : ""}`}
                  htmlFor="dep-authorised"
                >
                  {t("add.authorised", { name: playerName })}
                </label>
              </div>
            )}
            {isAdult && (
              <FieldError
                id="authorisedByPlayer-error"
                message={errors.authorisedByPlayer}
                className="mb-4"
              />
            )}

            <div className="check-row">
              <input
                id="dep-terms"
                type="checkbox"
                className="checkbox"
                checked={form.acceptTerms}
                onChange={(e) => set("acceptTerms", e.target.checked)}
                aria-invalid={Boolean(errors.acceptTerms)}
                aria-describedby={describedBy("acceptTerms")}
              />
              <label
                className={`check-label ${errors.acceptTerms ? "mb-0" : ""}`}
                htmlFor="dep-terms"
              >
                {t.rich(isMinor ? "add.termsMinor" : "add.termsAdult", {
                  name: playerName,
                  terms: (chunks) => (
                    <Link href="/terms" target="_blank">
                      {chunks}
                    </Link>
                  ),
                  privacy: (chunks) => (
                    <Link href="/privacy" target="_blank">
                      {chunks}
                    </Link>
                  ),
                })}
              </label>
            </div>
            <FieldError
              id="acceptTerms-error"
              message={errors.acceptTerms}
              className="mb-4"
            />
          </>
        )}

        <div className="mt-2 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            className="btn-secondary px-6"
            onClick={onCancel}
            disabled={saving}
          >
            {t("cancel")}
          </button>
          {(isMinor || isAdult) && (
            <button
              type="submit"
              className="btn-primary px-6 sm:w-fit"
              disabled={saving}
            >
              {saving ? t("add.adding") : t("add.submit")}
            </button>
          )}
        </div>
      </TitledCard>
    </form>
  );
}
