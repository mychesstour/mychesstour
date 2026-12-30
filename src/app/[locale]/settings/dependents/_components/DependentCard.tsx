"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import IdentityDocumentFields, {
  EMPTY_IDENTITY,
  useIdentityLabel,
} from "@/components/IdentityDocumentFields";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import {
  checkIdentityDocument,
  type IdentityProblem,
} from "@/lib/identity/document";
import {
  errorAttributes,
  FORM_ERROR,
  useShowFirstError,
} from "@/lib/forms/first-error";
import { countryName } from "@/lib/reference/countries";
import { FIDE_ID_UNLISTED } from "@/lib/reference/fide";
import { MCF_ID_UNLISTED } from "@/lib/reference/mcf";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { CONTACT_EMAIL_RE } from "@/lib/guardianship/dependent-options";
import type { DependentView } from "@/services/guardianship/dependents";
import OkuVerificationCard from "@/app/[locale]/settings/_components/OkuVerificationCard";
import {
  revokeDependent,
  updateDependent,
  useApiErrorText,
  type RevokeResult,
} from "./dependents-api";

type Mode = "view" | "edit" | "remove";

interface FieldProblem {
  field: "fide" | "mcf" | "contact-email";
  text: string;
}

function fullName(dependent: DependentView): string {
  return `${dependent.first_name} ${dependent.last_name}`;
}

function useGenderLabel(): (gender: DependentView["gender"]) => string {
  const t = useTranslations("Chess.gender");
  return (gender) => (gender ? t(gender) : "");
}

function Detail({ label, value }: { label: string; value: string }) {
  const t = useTranslations("Dependents");
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
        {label}
      </dt>
      <dd className="font-lato text-text-body text-sm">
        {value || <span className="text-text-disabled">{t("notSet")}</span>}
      </dd>
    </div>
  );
}

function LockedValue({ label, value }: { label: string; value: string }) {
  const t = useTranslations("Dependents");
  return (
    <div className="form-group">
      <p className="input-label mb-1.5">{label}</p>
      <p className="font-lato text-text-body text-sm">{value}</p>
      <p className="input-hint">{t("contactSupport")}</p>
    </div>
  );
}

function parseId(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^\d{1,10}$/.test(trimmed) && Number(trimmed) > 0
    ? Number(trimmed)
    : "invalid";
}

function EditForm({
  dependent,
  onSaved,
  onCancel,
}: {
  dependent: DependentView;
  onSaved: (updated: DependentView) => void;
  onCancel: () => void;
}) {
  const locale = useLocale();
  const t = useTranslations("Dependents");
  const tChess = useTranslations("Chess");
  const tIdentity = useTranslations("Identity");
  const identityLabel = useIdentityLabel();
  const genderLabel = useGenderLabel();
  const apiErrorText = useApiErrorText();
  const [gender, setGender] = useState("");
  const [nationality, setNationality] = useState("");
  const [identity, setIdentity] = useState(EMPTY_IDENTITY);
  const [identityProblem, setIdentityProblem] =
    useState<IdentityProblem | null>(null);
  const unconfirmedFideId =
    dependent.fide_id != null && !dependent.fide_rating_verified
      ? String(dependent.fide_id)
      : "";
  const [fideId, setFideId] = useState(unconfirmedFideId);
  const [unlistedFideId, setUnlistedFideId] = useState<string | null>(null);
  const acceptUnlistedFideId =
    fideId.trim() !== "" && fideId === unlistedFideId;
  const unconfirmedMcfId =
    dependent.national_rating_id != null && !dependent.national_rating_verified
      ? String(dependent.national_rating_id)
      : "";
  const [mcfId, setMcfId] = useState(unconfirmedMcfId);
  const [unlistedMcfId, setUnlistedMcfId] = useState<string | null>(null);
  const acceptUnlistedMcfId = mcfId.trim() !== "" && mcfId === unlistedMcfId;
  const [contactEmail, setContactEmail] = useState(
    dependent.contact_email ?? "",
  );
  const [fieldProblem, setFieldProblem] = useState<FieldProblem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();
  const [saving, setSaving] = useState(false);
  const firstFieldRef = useRef<HTMLHeadingElement>(null);
  const name = fullName(dependent);
  const adultWithoutLogin =
    !dependent.has_account && dependent.basis !== "minor";

  useEffect(() => {
    firstFieldRef.current?.focus();
  }, []);

  function buildBody(): Record<string, unknown> | null {
    const body: Record<string, unknown> = {};
    if (dependent.gender == null && gender) body.gender = gender;
    if (dependent.nationality == null && nationality)
      body.nationality = nationality;
    if (identity.id_type) {
      const check = checkIdentityDocument(identity, {
        date_of_birth: dependent.date_of_birth,
        nationality: dependent.nationality ?? (nationality || null),
      });
      if (!check.ok) {
        setIdentityProblem(check.problem);
        return null;
      }
      Object.assign(body, identity);
    }
    for (const [key, field, raw, label, locked, unconfirmed] of [
      [
        "fide_id",
        "fide",
        fideId,
        t("fideId"),
        dependent.fide_rating_verified,
        unconfirmedFideId,
      ],
      [
        "national_rating_id",
        "mcf",
        mcfId,
        t("mcfId"),
        dependent.national_rating_verified,
        unconfirmedMcfId,
      ],
    ] as const) {
      if (locked) continue;
      const parsed = parseId(raw);
      if (parsed === "invalid") {
        setFieldProblem({ field, text: t("idNotNumber", { label }) });
        return null;
      }
      if (raw.trim() !== unconfirmed) body[key] = parsed;
    }
    if (acceptUnlistedFideId) body.accept_unlisted_fide_id = true;
    if (acceptUnlistedMcfId) body.accept_unlisted_national_rating_id = true;
    if (adultWithoutLogin) {
      const email = contactEmail.trim().toLowerCase();
      if (email && !CONTACT_EMAIL_RE.test(email)) {
        setFieldProblem({ field: "contact-email", text: t("invalidEmail") });
        return null;
      }
      if (email !== (dependent.contact_email ?? "")) {
        body.contact_email = email || null;
      }
    }
    return body;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setIdentityProblem(null);
    setFieldProblem(null);
    setError(null);
    const body = buildBody();
    if (!body) {
      showFirstError();
      return;
    }
    if (Object.keys(body).length === 0) {
      onCancel();
      return;
    }
    setSaving(true);
    const result = await updateDependent(dependent.id, body);
    setSaving(false);
    if (result.ok) onSaved(result.data);
    else {
      if (result.code === FIDE_ID_UNLISTED) setUnlistedFideId(fideId);
      if (result.code === MCF_ID_UNLISTED) setUnlistedMcfId(mcfId);
      setError(apiErrorText(result));
      showFirstError();
    }
  }

  const idPrefix = `dep-${dependent.id}`;
  const problemOf = (field: FieldProblem["field"]) =>
    fieldProblem?.field === field ? fieldProblem.text : null;
  const fieldError = (field: FieldProblem["field"]) =>
    problemOf(field) && (
      <p id={`${idPrefix}-${field}-error`} className="input-hint error">
        {problemOf(field)}
      </p>
    );

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="mt-4">
      <h4
        ref={firstFieldRef}
        tabIndex={-1}
        className="font-cinzel text-text-secondary mb-3 text-sm font-semibold tracking-wider outline-none"
      >
        {t("editHeading", { name })}
      </h4>
      {error && (
        <div {...FORM_ERROR} className="error-banner" role="alert">
          <p className="error-text">{error}</p>
        </div>
      )}
      <p className="font-lato text-text-muted mb-4 text-xs">{t("editIntro")}</p>

      <div className="input-row">
        {dependent.gender == null ? (
          <div className="form-group">
            <label
              className="input-label mb-1.5 block"
              htmlFor={`${idPrefix}-gender`}
            >
              {t("gender")}
            </label>
            <select
              id={`${idPrefix}-gender`}
              className="input"
              value={gender}
              onChange={(e) => setGender(e.target.value)}
            >
              <option value="">{t("select")}</option>
              <option value="male">{genderLabel("male")}</option>
              <option value="female">{genderLabel("female")}</option>
            </select>
          </div>
        ) : (
          <LockedValue
            label={t("gender")}
            value={genderLabel(dependent.gender)}
          />
        )}

        {dependent.nationality == null ? (
          <div className="form-group">
            <label
              className="input-label mb-1.5 block"
              htmlFor={`${idPrefix}-nationality`}
            >
              {t("nationality")}
            </label>
            <CountryDropdown
              id={`${idPrefix}-nationality`}
              placeholder={t("selectCountry")}
              onChange={(c) => setNationality(c.alpha2)}
              {...errorAttributes(
                `${idPrefix}-id-error`,
                identityProblem === "nationality",
              )}
            />
          </div>
        ) : (
          <LockedValue
            label={t("nationality")}
            value={countryName(dependent.nationality, locale) ?? ""}
          />
        )}
      </div>

      {dependent.id_type == null ? (
        <IdentityDocumentFields
          idPrefix={idPrefix}
          value={identity}
          onChange={setIdentity}
          problem={identityProblem}
        />
      ) : (
        <LockedValue
          label={tIdentity("document")}
          value={identityLabel(dependent)}
        />
      )}

      <div className="input-row">
        {!dependent.fide_rating_verified ? (
          <div className="form-group">
            <label
              className="input-label mb-1.5 block"
              htmlFor={`${idPrefix}-fide`}
            >
              {t("fideId")}
            </label>
            <input
              id={`${idPrefix}-fide`}
              className={`input ${problemOf("fide") ? "input-error" : ""}`}
              inputMode="numeric"
              value={fideId}
              onChange={(e) => setFideId(e.target.value)}
              {...errorAttributes(
                `${idPrefix}-fide-error`,
                problemOf("fide"),
                unconfirmedFideId ? `${idPrefix}-fide-hint` : undefined,
              )}
            />
            {fieldError("fide")}
            {unconfirmedFideId && (
              <p className="input-hint" id={`${idPrefix}-fide-hint`}>
                {tChess("fideIdUnconfirmedHint")}
              </p>
            )}
          </div>
        ) : (
          <LockedValue label={t("fideId")} value={String(dependent.fide_id)} />
        )}

        {!dependent.national_rating_verified ? (
          <div className="form-group">
            <label
              className="input-label mb-1.5 block"
              htmlFor={`${idPrefix}-mcf`}
            >
              {t("mcfId")}
            </label>
            <input
              id={`${idPrefix}-mcf`}
              className={`input ${problemOf("mcf") ? "input-error" : ""}`}
              inputMode="numeric"
              value={mcfId}
              onChange={(e) => setMcfId(e.target.value)}
              {...errorAttributes(
                `${idPrefix}-mcf-error`,
                problemOf("mcf"),
                unconfirmedMcfId ? `${idPrefix}-mcf-hint` : undefined,
              )}
            />
            {fieldError("mcf")}
            {unconfirmedMcfId && (
              <p className="input-hint" id={`${idPrefix}-mcf-hint`}>
                {tChess("mcfIdUnconfirmedHint")}
              </p>
            )}
          </div>
        ) : (
          <LockedValue
            label={t("mcfId")}
            value={String(dependent.national_rating_id)}
          />
        )}
      </div>

      {adultWithoutLogin && (
        <div className="form-group">
          <label
            className="input-label mb-1.5 block"
            htmlFor={`${idPrefix}-contact-email`}
          >
            {t("theirEmail")}
          </label>
          <input
            id={`${idPrefix}-contact-email`}
            type="email"
            className={`input ${problemOf("contact-email") ? "input-error" : ""}`}
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            autoComplete="off"
            {...errorAttributes(
              `${idPrefix}-contact-email-error`,
              problemOf("contact-email"),
              `${idPrefix}-contact-email-hint`,
            )}
          />
          {fieldError("contact-email")}
          <p id={`${idPrefix}-contact-email-hint`} className="input-hint">
            {t("contactEmailEditHint")}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          className="btn-secondary px-6"
          onClick={onCancel}
          disabled={saving}
        >
          {t("cancel")}
        </button>
        <button
          type="submit"
          className="btn-primary px-6 sm:w-fit"
          disabled={saving}
        >
          {saving
            ? t("saving")
            : acceptUnlistedFideId || acceptUnlistedMcfId
              ? tChess("idKeepUnlisted")
              : t("save")}
        </button>
      </div>
    </form>
  );
}

function RemovePanel({
  dependent,
  onRemoved,
  onCancel,
}: {
  dependent: DependentView;
  onRemoved: (result: RevokeResult) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Dependents");
  const apiErrorText = useApiErrorText();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const promptRef = useRef<HTMLParagraphElement>(null);
  const name = fullName(dependent);

  useEffect(() => {
    promptRef.current?.focus();
  }, []);

  async function confirm() {
    setBusy(true);
    setError(null);
    const result = await revokeDependent(dependent.id);
    setBusy(false);
    if (result.ok) onRemoved(result.data);
    else setError(apiErrorText(result));
  }

  return (
    <div className="border-border mt-4 border-t pt-4">
      <p
        ref={promptRef}
        tabIndex={-1}
        className="font-lato text-text-secondary mb-3 text-sm outline-none"
      >
        {t("removePrompt", { name })}
      </p>
      {error && (
        <div className="error-banner" role="alert">
          <p className="error-text">{error}</p>
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          className="btn-secondary px-6"
          onClick={onCancel}
          disabled={busy}
        >
          {t("keep", { name: dependent.first_name })}
        </button>
        <button
          type="button"
          className="btn-danger px-6 sm:w-fit"
          onClick={confirm}
          disabled={busy}
        >
          {busy ? t("removing") : t("removeDependent")}
        </button>
      </div>
    </div>
  );
}

export default function DependentCard({
  dependent,
  onUpdated,
  onRemoved,
}: {
  dependent: DependentView;
  onUpdated: (updated: DependentView) => void;
  onRemoved: (dependent: DependentView, result: RevokeResult) => void;
}) {
  const t = useTranslations("Dependents");
  const tChess = useTranslations("Chess");
  const tIdentity = useTranslations("Identity");
  const identityLabel = useIdentityLabel();
  const locale = useLocale();
  const genderLabel = useGenderLabel();
  const [mode, setMode] = useState<Mode>("view");
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const name = fullName(dependent);
  const isMinor = dependent.basis === "minor";

  const returnFocus = useRef(false);

  useEffect(() => {
    if (mode === "view" && returnFocus.current) {
      returnFocus.current = false;
      editButtonRef.current?.focus();
    }
  }, [mode]);

  function backToView() {
    returnFocus.current = true;
    setMode("view");
  }

  return (
    <li className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3
            id={`dep-${dependent.id}-name`}
            className="font-cinzel text-text-primary text-base font-semibold tracking-wide"
          >
            {name}
          </h3>
          <p className="font-lato text-text-muted mt-0.5 text-xs">
            {t(`relationship.${dependent.relationship}`)} ·{" "}
            {isMinor ? t("under18") : t("adultWithPermission")}
          </p>
        </div>
        {mode === "view" && (
          <div className="flex gap-4">
            <button
              ref={editButtonRef}
              type="button"
              className="font-lato text-gold-muted hover:text-gold-bright text-sm underline"
              onClick={() => setMode("edit")}
              aria-label={t("editLabel", { name })}
            >
              {t("edit")}
            </button>
            <button
              type="button"
              className="font-lato text-text-muted hover:text-danger text-sm underline"
              onClick={() => setMode("remove")}
              aria-label={t("removeLabel", { name })}
            >
              {t("remove")}
            </button>
          </div>
        )}
      </div>

      {mode !== "edit" && (
        <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Detail
            label={t("dateOfBirth")}
            value={
              dependent.date_of_birth
                ? formatCalendarDate(dependent.date_of_birth, undefined, locale)
                : ""
            }
          />
          <Detail label={t("gender")} value={genderLabel(dependent.gender)} />
          <Detail
            label={t("nationality")}
            value={countryName(dependent.nationality, locale) ?? ""}
          />
          <Detail
            label={tIdentity("document")}
            value={identityLabel(dependent)}
          />
          <Detail
            label={t("fideId")}
            value={
              dependent.fide_id != null && !dependent.fide_rating_verified
                ? tChess("idUnconfirmed", { id: String(dependent.fide_id) })
                : String(dependent.fide_id ?? "")
            }
          />
          <Detail
            label={t("mcfId")}
            value={
              dependent.national_rating_id != null &&
              !dependent.national_rating_verified
                ? tChess("idUnconfirmed", {
                    id: String(dependent.national_rating_id),
                  })
                : String(dependent.national_rating_id ?? "")
            }
          />
          {!isMinor && (
            <Detail
              label={t("theirEmail")}
              value={dependent.contact_email ?? ""}
            />
          )}
        </dl>
      )}

      {mode === "view" && (
        <OkuVerificationCard
          key={`${dependent.oku_status}-${dependent.oku_review_note ?? ""}`}
          playerId={dependent.id}
          status={dependent.oku_status}
          rejectionReason={dependent.oku_review_note}
          prizeConsent={dependent.oku_prize_consent}
          dependent={{
            firstName: dependent.first_name,
            basis: dependent.basis,
          }}
          onStatusChange={(oku_status) =>
            onUpdated({ ...dependent, oku_status, oku_review_note: null })
          }
        />
      )}

      {mode === "edit" && (
        <EditForm
          dependent={dependent}
          onSaved={(updated) => {
            onUpdated(updated);
            backToView();
          }}
          onCancel={backToView}
        />
      )}

      {mode === "remove" && (
        <RemovePanel
          dependent={dependent}
          onRemoved={(result) => onRemoved(dependent, result)}
          onCancel={backToView}
        />
      )}
    </li>
  );
}
