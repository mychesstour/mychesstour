"use client";

import { useTranslations } from "next-intl";
import type messages from "@/i18n/messages/en.json";
import {
  accountNumberLengthMismatch,
  type MalaysianBank,
} from "@/lib/reference/malaysian-banks";

export interface BankAccountValues {
  bankName: string;
  bankCode: string;
  accountHolder: string;
  accountNumber: string;
}

export function normalizeAccountNumber(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

const ACCOUNT_NUMBER_PATTERN = /^\d{5,20}$/;

export interface BankAccountProblem {
  key: keyof (typeof messages)["BankAccount"]["errors"];
  values?: Record<string, string | number>;
}

export function validateBankAccount(
  values: BankAccountValues,
  { requireBankCode }: { requireBankCode: boolean },
): BankAccountProblem | null {
  if (requireBankCode) {
    if (!values.bankCode) return { key: "chooseBank" };
  } else {
    if (!values.bankName.trim()) return { key: "bankNameRequired" };
    if (values.bankName.trim().length > 100) return { key: "bankNameTooLong" };
  }
  if (!values.accountHolder.trim()) return { key: "holderRequired" };
  if (values.accountHolder.trim().length > 255)
    return { key: "holderTooLong" };
  const accountNumber = normalizeAccountNumber(values.accountNumber);
  if (!ACCOUNT_NUMBER_PATTERN.test(accountNumber))
    return { key: "accountDigits" };
  if (requireBankCode) {
    const mismatch = accountNumberLengthMismatch(values.bankCode, accountNumber);
    if (mismatch)
      return mismatch.min === mismatch.max
        ? { key: "accountLengthExact", values: mismatch }
        : { key: "accountLengthRange", values: mismatch };
  }
  return null;
}

export function useBankAccountProblemText(): (
  problem: BankAccountProblem,
) => string {
  const t = useTranslations("BankAccount.errors");
  return (problem) => t(problem.key, problem.values);
}

interface Props {
  values: BankAccountValues;
  onChange: (patch: Partial<BankAccountValues>) => void;
  banks?: readonly MalaysianBank[];
  existingLast4?: string | null;
  idPrefix?: string;
  disabled?: boolean;
}

export default function BankAccountFields({
  values,
  onChange,
  banks,
  existingLast4,
  idPrefix = "bank",
  disabled = false,
}: Props) {
  const t = useTranslations("BankAccount");
  return (
    <>
      <div className="form-group">
        <div className="label-row">
          <label className="input-label" htmlFor={`${idPrefix}_name`}>
            {t("bank")}
          </label>
        </div>
        {banks ? (
          <select
            id={`${idPrefix}_name`}
            className="input"
            value={values.bankCode}
            disabled={disabled}
            onChange={(e) => onChange({ bankCode: e.target.value })}
          >
            <option value="">{t("selectBank")}</option>
            {banks.map((bank) => (
              <option key={bank.swift} value={bank.swift}>
                {bank.name}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={`${idPrefix}_name`}
            className="input"
            type="text"
            placeholder={t("bankPlaceholder")}
            value={values.bankName}
            maxLength={100}
            disabled={disabled}
            onChange={(e) => onChange({ bankName: e.target.value })}
          />
        )}
      </div>

      <div className="form-group">
        <div className="label-row">
          <label className="input-label" htmlFor={`${idPrefix}_account_holder`}>
            {t("holder")}
          </label>
        </div>
        <input
          id={`${idPrefix}_account_holder`}
          className="input"
          type="text"
          placeholder={t("holderPlaceholder")}
          value={values.accountHolder}
          maxLength={255}
          disabled={disabled}
          onChange={(e) => onChange({ accountHolder: e.target.value })}
        />
      </div>

      <div className="form-group">
        <div className="label-row">
          <label className="input-label" htmlFor={`${idPrefix}_account_number`}>
            {t("number")}
          </label>
        </div>
        <input
          id={`${idPrefix}_account_number`}
          className="input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={
            existingLast4
              ? t("numberExisting", { last4: existingLast4 })
              : t("numberPlaceholder")
          }
          value={values.accountNumber}
          disabled={disabled}
          onChange={(e) =>
            onChange({ accountNumber: e.target.value.replace(/[^\d\s-]/g, "") })
          }
        />
      </div>
    </>
  );
}
