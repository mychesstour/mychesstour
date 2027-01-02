"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import PasswordRequirements, {
  PasswordStrength,
} from "@/components/PasswordRequirements";
import { Card, CardTitle } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import {
  errorAttributes,
  FORM_ERROR,
  useShowFirstError,
} from "@/lib/forms/first-error";
import {
  checkPasswordRequirements,
  getPasswordStrength,
} from "@/services/auth/auth-validation";
import {
  changePassword,
  type ChangePasswordField,
  type ChangePasswordResult,
} from "../_actions/changePassword";

const EMPTY: Record<ChangePasswordField, string> = {
  currentPassword: "",
  password: "",
  confirmPassword: "",
};

const NO_RESULT: ChangePasswordResult = {
  changed: false,
  error: null,
  fieldErrors: {},
};

const REQUIREMENTS_ID = "change-password-requirements";

function PasswordField({
  name,
  label,
  autoComplete,
  value,
  onChange,
  error,
  hintId,
  children,
}: {
  name: ChangePasswordField;
  label: string;
  autoComplete: "current-password" | "new-password";
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hintId?: string;
  children?: React.ReactNode;
}) {
  const t = useTranslations("Common");
  const [shown, setShown] = useState(false);
  const id = `change-${name}`;
  return (
    <div className="form-group">
      <div className="label-row">
        <label className="input-label" htmlFor={id}>
          {label}
        </label>
      </div>
      <div className="input-wrap">
        <input
          id={id}
          name={name}
          className={`input input--icon${error ? "input-error" : ""}`}
          type={shown ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          {...errorAttributes(`${id}-error`, error, hintId)}
        />
        <button
          type="button"
          className="eye-btn"
          onClick={() => setShown((current) => !current)}
          aria-label={shown ? t("hidePassword") : t("showPassword")}
        >
          <span
            className={shown ? "eye-off-icon" : "eye-icon"}
            aria-hidden="true"
          />
        </button>
      </div>
      {children}
      {error && (
        <p id={`${id}-error`} className="input-hint error">
          {error}
        </p>
      )}
    </div>
  );
}

export default function PasswordCard() {
  const t = useTranslations("PasswordSettings");
  const tField = useTranslations("Auth.fields");
  const tNew = useTranslations("Auth.updatePassword");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(EMPTY);
  const [result, setResult] = useState(NO_RESULT);
  const [pending, startTransition] = useTransition();
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();
  const { error, fieldErrors } = result;

  const field = (name: ChangePasswordField) => ({
    name,
    value: values[name],
    error: fieldErrors[name],
    onChange: (value: string) =>
      setValues((current) => ({ ...current, [name]: value })),
  });

  function toggle(next: boolean) {
    setOpen(next);
    setValues(EMPTY);
    setResult(NO_RESULT);
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      try {
        const next = await changePassword(formData);
        setResult(next);
        if (next.changed) {
          setValues(EMPTY);
          setOpen(false);
          return;
        }
      } catch {
        setResult({ ...NO_RESULT, error: tCommon("networkError") });
      }
      showFirstError();
    });
  }

  return (
    <Card className="gap-4 px-6">
      <CardTitle className="font-cinzel text-text-primary border-border border-b pb-3 tracking-wider">
        <h2>{t("title")}</h2>
      </CardTitle>

      {result.changed && (
        <p
          role="status"
          className="border-success-border bg-success-bg text-success font-lato rounded-md border px-4 py-2.5 text-sm"
        >
          {t("changed")}
        </p>
      )}

      {open ? (
        <form ref={formRef} onSubmit={handleSubmit} noValidate>
          {error && (
            <div {...FORM_ERROR} className="error-banner mb-5" role="alert">
              <p className="error-text">{error}</p>
            </div>
          )}

          <PasswordField
            {...field("currentPassword")}
            label={t("current")}
            autoComplete="current-password"
          >
            <Link
              href="/auth/forgot-password"
              className="font-lato text-gold-bright mt-2 inline-block text-xs underline underline-offset-2"
            >
              {t("forgot")}
            </Link>
          </PasswordField>

          <PasswordField
            {...field("password")}
            label={tNew("newPassword")}
            autoComplete="new-password"
            hintId={REQUIREMENTS_ID}
          >
            <PasswordStrength met={getPasswordStrength(values.password)} />
            <PasswordRequirements
              id={REQUIREMENTS_ID}
              requirements={checkPasswordRequirements(values.password)}
              error={Boolean(fieldErrors.password)}
            />
          </PasswordField>

          <PasswordField
            {...field("confirmPassword")}
            label={tField("confirmPassword")}
            autoComplete="new-password"
          />

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              className="btn-secondary w-full"
              onClick={() => toggle(false)}
              disabled={pending}
            >
              {t("cancel")}
            </button>
            <button
              type="submit"
              className="btn-primary w-full"
              disabled={pending}
              aria-disabled={pending}
            >
              {pending ? t("submitting") : t("submit")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="font-lato text-text-secondary text-sm">{t("intro")}</p>
          <button
            type="button"
            className="btn-secondary self-start px-4 py-2 text-xs"
            onClick={() => toggle(true)}
          >
            {t("open")}
          </button>
        </>
      )}
    </Card>
  );
}
