"use client";

import { useTranslations } from "next-intl";
import TitledCard from "@/components/TitledCard";
import { Card } from "@/components/ui/card";
import { useState } from "react";
import IdentityDocumentFields, {
  EMPTY_IDENTITY,
  type IdentityFormValue,
} from "@/components/IdentityDocumentFields";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import { CLAIM_NUDGE_KEY, rememberDismissed } from "@/lib/nudges";
import { Link } from "@/i18n/navigation";
import {
  errorAttributes,
  FORM_ERROR,
  useShowFirstError,
} from "@/lib/forms/first-error";
import { MAX_DEPENDENT_NAME_LENGTH } from "@/lib/guardianship/dependent-options";
import {
  checkIdentityDocument,
  type IdentityProblem,
} from "@/lib/identity/document";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import ClaimRequestSent from "./ClaimRequestSent";

const NAME_FIELDS = [
  { key: "firstName", required: "firstNameRequired" },
  { key: "lastName", required: "lastNameRequired" },
] as const;

type NameField = (typeof NAME_FIELDS)[number]["key"];

interface Problems {
  firstName: boolean;
  lastName: boolean;
  nationality: boolean;
  identity: IdentityProblem | null;
}

const NO_PROBLEMS: Problems = {
  firstName: false,
  lastName: false,
  nationality: false,
  identity: null,
};

export default function ClaimProfileForm({
  requestedAt,
}: {
  requestedAt: string | null;
}) {
  const t = useTranslations("ClaimProfile");
  const tSettings = useTranslations("Settings");
  const [names, setNames] = useState<Record<NameField, string>>({
    firstName: "",
    lastName: "",
  });
  const [identity, setIdentity] = useState<IdentityFormValue>(EMPTY_IDENTITY);
  const [nationality, setNationality] = useState("");
  const [problems, setProblems] = useState<Problems>(NO_PROBLEMS);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [received, setReceived] = useState(false);
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();

  const needsNationality = identity.id_type === "passport";

  function findProblems(): Problems {
    const check = checkIdentityDocument(identity, {
      date_of_birth: null,
      nationality,
    });
    const problem = check.ok ? null : check.problem;
    return {
      firstName: !names.firstName.trim(),
      lastName: !names.lastName.trim(),
      nationality: needsNationality && !nationality,
      identity:
        problem === "nationality" || problem === "myKadBirthDate"
          ? null
          : problem,
    };
  }

  async function send(): Promise<string | null> {
    try {
      const res = await fetch("/api/v1/me/profile-claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: names.firstName.trim(),
          last_name: names.lastName.trim(),
          nationality: needsNationality ? nationality : null,
          ...identity,
        }),
      });
      if (res.ok) return null;
      const json = await res.json().catch(() => null);
      return json?.error?.message ?? t("failed");
    } catch {
      return t("network");
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    const found = findProblems();
    setProblems(found);
    setSubmitError(null);
    if (Object.values(found).some(Boolean)) {
      showFirstError();
      return;
    }
    setSending(true);
    const error = await send();
    setSending(false);
    if (error) {
      setSubmitError(error);
      showFirstError();
      return;
    }
    rememberDismissed(CLAIM_NUDGE_KEY);
    setReceived(true);
  }

  if (received) {
    return (
      <div role="status">
        <TitledCard title={t("receivedTitle")}>
          <p className="font-lato text-text-secondary mb-4 text-sm">
            {t("receivedBody", { email: SUPPORT_EMAIL })}
          </p>
          <Link href="/settings" className="btn-secondary inline-flex">
            {t("back")}
          </Link>
        </TitledCard>
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate>
      <Card className="block p-6">
        {requestedAt && (
          <div className="border-border mb-6 border-b">
            <ClaimRequestSent requestedAt={requestedAt} />
            <p className="font-lato text-text-secondary mb-4 text-sm">
              {t("sendAgain")}
            </p>
          </div>
        )}
        {Object.values(problems).some(Boolean) && (
          <div className="error-banner" role="alert">
            <p className="error-text">{t("fixFields")}</p>
          </div>
        )}
        {submitError && (
          <div {...FORM_ERROR} className="error-banner" role="alert">
            <p className="error-text">{submitError}</p>
          </div>
        )}

        <div className="input-row">
          {NAME_FIELDS.map(({ key, required }) => (
            <div key={key} className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor={`claim-${key}`}>
                  {t(key)}
                </label>
              </div>
              <input
                id={`claim-${key}`}
                className={`input ${problems[key] ? "input-error" : ""}`}
                value={names[key]}
                onChange={(e) =>
                  setNames((n) => ({ ...n, [key]: e.target.value }))
                }
                maxLength={MAX_DEPENDENT_NAME_LENGTH}
                autoComplete="off"
                {...errorAttributes(
                  `claim-${key}-error`,
                  problems[key],
                  "claim-name-hint",
                )}
              />
              {problems[key] && (
                <p id={`claim-${key}-error`} className="input-hint error">
                  {t(required)}
                </p>
              )}
            </div>
          ))}
        </div>
        <p id="claim-name-hint" className="input-hint -mt-2 mb-4">
          {t("nameHint")}
        </p>

        <IdentityDocumentFields
          idPrefix="claim"
          value={identity}
          onChange={setIdentity}
          problem={problems.identity}
          hint={t("identityHint")}
        />

        {needsNationality && (
          <div className="form-group">
            <div className="label-row">
              <label className="input-label" htmlFor="claim-nationality">
                {t("nationality")}
              </label>
            </div>
            <CountryDropdown
              id="claim-nationality"
              placeholder={tSettings("selectCountry")}
              defaultValue={nationality || undefined}
              onChange={(country) => setNationality(country.alpha2)}
              {...errorAttributes(
                "claim-nationality-error",
                problems.nationality,
                "claim-nationality-hint",
              )}
            />
            {problems.nationality && (
              <p id="claim-nationality-error" className="input-hint error">
                {t("nationalityRequired")}
              </p>
            )}
            <p id="claim-nationality-hint" className="input-hint">
              {t("nationalityHint")}
            </p>
          </div>
        )}

        <button
          type="submit"
          className="btn-primary w-full"
          disabled={sending}
          aria-disabled={sending}
        >
          {sending ? t("sending") : t("submit")}
        </button>
      </Card>
    </form>
  );
}
