"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import BankingForm, { type BankingDisplay } from "@/components/BankingForm";
import type { BankAccountStatus } from "@/app/[locale]/profile/types";

interface Props {
  bankName: string | null;
  bankCode: string | null;
  accountHolder: string | null;
  accountNumberLast4: string | null;
  status: BankAccountStatus | null;
  rejectionReason: string | null;
  bankHolderName: string | null;
}

// A player's account is checked with their bank only when a prize is to be
// sent to it, so "pending" is the normal resting state, not a problem.
const STATUS_CLASS: Record<BankAccountStatus, string> = {
  pending: "text-text-muted",
  verified: "text-success",
  rejected: "text-danger",
  name_mismatch: "text-warning",
};

// Banking / payout details card. Kept outside the main profile edit form because
// these fields are freely editable (not set-once) and sensitive: the account
// number is masked on display and re-entered in full to change. Mirrors the
// self-contained OkuVerificationCard shape.
//
// Removing the details is how a player withdraws their financial-data consent
// (#451): PATCH with every field null deactivates the account and records the
// withdrawal in the same transaction.
export default function BankingCard({
  bankName: initialBankName,
  bankCode: initialBankCode,
  accountHolder: initialAccountHolder,
  accountNumberLast4: initialLast4,
  status: initialStatus,
  rejectionReason: initialRejectionReason,
  bankHolderName: initialBankHolderName,
}: Props) {
  const t = useTranslations("Banking");
  const [bankHolderName, setBankHolderName] = useState(initialBankHolderName);
  const [display, setDisplay] = useState<BankingDisplay>({
    bank_name: initialBankName,
    bank_code: initialBankCode,
    bank_account_holder: initialAccountHolder,
    bank_account_number_last4: initialLast4,
    bank_account_status: initialStatus,
    bank_account_rejection_reason: initialRejectionReason,
  });
  const statusCopy = display.bank_account_status
    ? {
        label: t(`status.${display.bank_account_status}.label`),
        note: t(`status.${display.bank_account_status}.note`),
        className: STATUS_CLASS[display.bank_account_status],
      }
    : null;
  const [editing, setEditing] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const hasDetails = Boolean(
    display.bank_name ||
    display.bank_account_holder ||
    display.bank_account_number_last4,
  );

  function handleSaved(masked: BankingDisplay) {
    setDisplay(masked);
    setBankHolderName(null);
    setEditing(false);
  }

  async function handleRemove() {
    setRemoving(true);
    setRemoveError(null);
    try {
      const res = await fetch("/api/v1/profile/banking", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bank_code: null,
          account_holder: null,
          account_number: null,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setRemoveError(json?.error?.message ?? t("removeFailed"));
        return;
      }
      setDisplay({
        bank_name: null,
        bank_code: null,
        bank_account_holder: null,
        bank_account_number_last4: null,
        bank_account_status: null,
        bank_account_rejection_reason: null,
      });
      setBankHolderName(null);
      setConfirmingRemove(false);
    } catch {
      setRemoveError(t("networkError"));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="card p-6">
      <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
        {t("heading")}
      </h2>

      {editing ? (
        <>
          <p className="font-lato text-text-muted mb-4 text-sm">
            {t("editIntro")}
          </p>
          <BankingForm
            initial={display}
            onSaved={handleSaved}
            onCancel={() => setEditing(false)}
            submitLabel={t("saveDetails")}
          />
        </>
      ) : hasDetails ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3">
            <div className="border-border flex flex-col gap-0.5 border-b py-3">
              <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                {t("bankName")}
              </span>
              <span className="font-lato text-text-body text-sm">
                {display.bank_name || "—"}
              </span>
            </div>
            <div className="border-border flex flex-col gap-0.5 border-b py-3">
              <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                {t("accountHolder")}
              </span>
              <span className="font-lato text-text-body text-sm">
                {display.bank_account_holder || "—"}
              </span>
            </div>
            {bankHolderName && (
              <div className="border-border flex flex-col gap-0.5 border-b py-3">
                <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                  {t("nameAtBank")}
                </span>
                <span className="font-lato text-text-body text-sm">
                  {bankHolderName}
                </span>
              </div>
            )}
            <div className="border-border flex flex-col gap-0.5 border-b py-3">
              <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                {t("accountNumber")}
              </span>
              <span className="font-lato text-text-body text-sm">
                {display.bank_account_number_last4
                  ? `•••• ${display.bank_account_number_last4}`
                  : "—"}
              </span>
            </div>
            {statusCopy && (
              <div className="flex flex-col gap-0.5 py-3">
                <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                  {t("verification")}
                </span>
                <span className={`font-lato text-sm ${statusCopy.className}`}>
                  {statusCopy.label}
                  {display.bank_account_status === "rejected" &&
                    display.bank_account_rejection_reason &&
                    ` — ${display.bank_account_rejection_reason}`}
                </span>
                <span className="font-lato text-text-muted text-xs">
                  {statusCopy.note}
                </span>
              </div>
            )}
          </div>
          {confirmingRemove ? (
            <div className="flex flex-col gap-3">
              <p className="font-lato text-text-secondary text-sm">
                {t("removeWarning")}
              </p>
              {removeError && (
                <p className="font-lato text-sm text-red-400">{removeError}</p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  className="btn-secondary w-fit rounded-md"
                  onClick={() => {
                    setConfirmingRemove(false);
                    setRemoveError(null);
                  }}
                  disabled={removing}
                >
                  {t("keep")}
                </button>
                <button
                  type="button"
                  className="btn-primary w-fit rounded-md"
                  onClick={handleRemove}
                  disabled={removing}
                >
                  {removing ? t("removing") : t("removeConfirm")}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                className="btn-secondary w-fit rounded-md"
                onClick={() => setEditing(true)}
              >
                {t("edit")}
              </button>
              <button
                type="button"
                className="font-lato text-text-muted hover:text-text-secondary w-fit text-sm underline"
                onClick={() => setConfirmingRemove(true)}
              >
                {t("remove")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="font-lato text-text-muted text-sm">
            {t("emptyIntro")}
          </p>
          <button
            type="button"
            className="btn-primary w-fit rounded-md"
            onClick={() => setEditing(true)}
          >
            {t("add")}
          </button>
        </div>
      )}
    </div>
  );
}
