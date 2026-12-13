"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useState } from "react";
import Image from "next/image";
import { createClient } from "@/services/supabase/client";
import { AVATAR_BUCKET } from "@/lib/storage/avatar";
import { composePhone, splitPhone } from "@/lib/contact/phone";
import BankAccountFields, {
  normalizeAccountNumber,
  useBankAccountProblemText,
  validateBankAccount,
  type BankAccountValues,
} from "@/components/BankAccountFields";
import { acceptedLegalVersionPath } from "@/lib/reference/legal";
import { MALAYSIAN_BANKS } from "@/lib/reference/malaysian-banks";
import type {
  MaskedBankAccount,
  OrgDocumentSummary,
  OrgProfile,
} from "../page";

const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp";
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

const ENTITY_TYPES = ["company", "society", "individual"] as const;

const DOC_TYPES = [
  "ssm",
  "ros",
  "authorization_letter",
  "identity_document",
  "other",
] as const;

const BANK_STATUS_CLASS: Record<MaskedBankAccount["status"], string> = {
  pending: "bg-warning/15 text-warning border border-warning/20",
  verified: "bg-success/10 text-success border border-success/20",
  rejected: "bg-danger/15 text-danger border border-danger/20",
  name_mismatch: "bg-warning/15 text-warning border border-warning/20",
};

function isOneOf<T extends string>(
  values: readonly T[],
  value: string,
): value is T {
  return (values as readonly string[]).includes(value);
}

interface Props {
  organization: OrgProfile;
  bankAccount: MaskedBankAccount | null;
  registeredName: string | null;
  canManageBank: boolean;
  documents: OrgDocumentSummary[];
}

function Card({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="card mb-6 overflow-hidden">
      <div className="border-border bg-bg-raised border-b px-5 py-3">
        <h2 className="font-cinzel text-text-primary text-sm font-bold tracking-wide uppercase">
          {title}
        </h2>
        {description && (
          <p className="font-lato text-text-muted mt-1 text-xs">
            {description}
          </p>
        )}
      </div>
      <div className="px-5 py-5">{children}</div>
    </section>
  );
}

export default function OrgSettingsClient({
  organization,
  bankAccount,
  registeredName,
  canManageBank,
  documents,
}: Props) {
  const router = useRouter();
  const t = useTranslations("OrgSettings");
  const tApply = useTranslations("OrgApply");

  // ---- Profile -------------------------------------------------------------
  const bankProblemText = useBankAccountProblemText();
  const [name, setName] = useState(organization.name);
  const [description, setDescription] = useState(organization.description ?? "");
  const [email, setEmail] = useState(organization.email ?? "");
  const initialPhone = splitPhone(organization.phone);
  const [phoneCode, setPhoneCode] = useState(initialPhone.countryCode);
  const [phoneNumber, setPhoneNumber] = useState(initialPhone.number);
  const [pastRefs, setPastRefs] = useState(
    organization.past_tournament_refs ?? "",
  );
  const [avatarUrl, setAvatarUrl] = useState(organization.avatar_url);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);

  // ---- Bank account --------------------------------------------------------
  const [editingBank, setEditingBank] = useState(false);
  const [bank, setBank] = useState<BankAccountValues>({
    bankName: bankAccount?.bank_name ?? "",
    bankCode: bankAccount?.bank_code ?? "",
    accountHolder: bankAccount?.account_holder ?? "",
    accountNumber: "",
  });
  const [bankSaving, setBankSaving] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);

  async function handleProfileSave(e: React.FormEvent) {
    e.preventDefault();
    if (profileSaving) return;

    setProfileSaving(true);
    setProfileError(null);
    setProfileSaved(false);

    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        description: description.trim() || null,
        email: email.trim(),
        phone: composePhone(phoneCode, phoneNumber),
        past_tournament_refs: pastRefs.trim() || null,
      };

      if (avatarFile) {
        if (avatarFile.size > AVATAR_MAX_BYTES) {
          setProfileError(t("logoTooBig"));
          return;
        }
        const supabase = createClient();
        const ext = avatarFile.name.split(".").pop()?.toLowerCase() ?? "png";
        // The org-scoped avatars policy (005_bucket_policies.sql) checks
        // has_org_permission(..., 'org.manage') on this folder segment.
        const path = `organizations/${organization.id}/${Date.now()}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from(AVATAR_BUCKET)
          .upload(path, avatarFile, {
            upsert: true,
            cacheControl: "31536000",
          });

        if (uploadError) {
          setProfileError(t("logoUploadFailed"));
          return;
        }

        payload.avatar_path = path;
      }

      const res = await fetch(`/api/v1/organizations/${organization.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const json = await res.json().catch(() => null);

      if (!res.ok) {
        setProfileError(json?.error?.message ?? t("saveFailed"));
        return;
      }

      if (typeof json?.data?.avatar_url === "string") {
        setAvatarUrl(json.data.avatar_url);
      }
      setAvatarFile(null);
      setProfileSaved(true);
      router.refresh();
    } catch {
      setProfileError(t("networkError"));
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleBankSave() {
    if (bankSaving) return;

    const validationError = validateBankAccount(bank, {
      requireBankCode: true,
    });
    if (validationError) {
      setBankError(bankProblemText(validationError));
      return;
    }

    setBankSaving(true);
    setBankError(null);

    try {
      const res = await fetch(
        `/api/v1/organizations/${organization.id}/bank-account`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            bank_code: bank.bankCode,
            account_holder: bank.accountHolder.trim(),
            account_number: normalizeAccountNumber(bank.accountNumber),
          }),
        },
      );

      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setBankError(json?.error?.message ?? t("saveFailed"));
        return;
      }

      setEditingBank(false);
      setBank((prev) => ({ ...prev, accountNumber: "" }));
      router.refresh();
    } catch {
      setBankError(t("networkError"));
    } finally {
      setBankSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Link
          href={`/my/organizations/${organization.id}`}
          className="font-lato text-text-muted hover:text-text-primary text-sm transition-colors"
        >
          {t("back")}
        </Link>
        <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
          {t("heading")}
        </h1>
      </div>

      {/* ---- Organization profile ---- */}
      <Card
        title={t("profile")}
        description={t("profileHint")}
      >
        <form onSubmit={handleProfileSave}>
          {/* Image is `unoptimized` like every other remote avatar here: there
              is no next.config remotePatterns entry for the storage host. */}
          <div className="mb-5 flex items-center gap-4">
            {avatarUrl ? (
              <Image
                src={avatarUrl}
                alt=""
                width={64}
                height={64}
                unoptimized
                className="border-border h-16 w-16 rounded-full border object-cover"
              />
            ) : (
              <div className="border-border bg-bg-raised text-gold-bright flex h-16 w-16 items-center justify-center rounded-full border text-2xl">
                ♜
              </div>
            )}
            <div className="flex flex-col gap-1">
              <input
                type="file"
                accept={AVATAR_ACCEPT}
                aria-label={t("logo")}
                onChange={(e) => {
                  setAvatarFile(e.target.files?.[0] ?? null);
                  setProfileError(null);
                }}
                className="font-lato text-text-secondary text-sm"
              />
              <p className="font-lato text-text-muted text-xs">
                {t("logoHint")}
              </p>
            </div>
          </div>

          <div className="form-group">
            <div className="label-row">
              <label className="input-label" htmlFor="org_name">
                {t("name")}
              </label>
            </div>
            <input
              id="org_name"
              className="input"
              type="text"
              value={name}
              maxLength={255}
              onChange={(e) => {
                setName(e.target.value);
                setProfileError(null);
              }}
            />
          </div>

          <div className="form-group">
            <div className="label-row">
              <label className="input-label" htmlFor="org_description">
                {t("description")}
              </label>
            </div>
            <textarea
              id="org_description"
              className="input resize-y"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="input-row">
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="org_email">
                  {t("email")}
                </label>
              </div>
              <input
                id="org_email"
                className="input"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setProfileError(null);
                }}
              />
            </div>
            <div className="form-group">
              <div className="label-row">
                <label className="input-label" htmlFor="org_phone">
                  {t("phone")}
                </label>
              </div>
              <div className="flex gap-2">
                <div className="flex w-24 shrink-0 items-center gap-1">
                  <span className="font-lato text-text-secondary text-sm">+</span>
                  <input
                    className="input"
                    type="tel"
                    inputMode="numeric"
                    value={phoneCode}
                    maxLength={4}
                    placeholder="60"
                    aria-label={t("phoneCountryCode")}
                    onChange={(e) => setPhoneCode(e.target.value)}
                  />
                </div>
                <input
                  id="org_phone"
                  className="input"
                  type="tel"
                  value={phoneNumber}
                  placeholder="12-345 6789"
                  aria-label={t("phoneNumber")}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="form-group">
            <div className="label-row">
              <label className="input-label" htmlFor="org_past_refs">
                {t("pastRefs")}
              </label>
            </div>
            <textarea
              id="org_past_refs"
              className="input resize-y"
              rows={3}
              value={pastRefs}
              onChange={(e) => setPastRefs(e.target.value)}
            />
          </div>

          {profileError && (
            <p className="font-lato text-error mb-3 text-sm" role="alert">
              {profileError}
            </p>
          )}
          {profileSaved && !profileError && (
            <p className="font-lato mb-3 text-sm text-emerald-400">
              {t("saved")}
            </p>
          )}

          <button
            type="submit"
            className="btn-primary rounded-md"
            disabled={profileSaving}
          >
            {profileSaving ? t("saving") : t("saveProfile")}
          </button>
        </form>
      </Card>

      {/* ---- Payout bank account ---- */}
      {canManageBank && (
        <Card
          title={t("bank")}
          description={t("bankHint")}
        >
          {!editingBank && bankAccount && (
            <div className="mb-4">
              <div className="mb-3 flex items-center gap-3">
                <span
                  className={`font-cinzel rounded-md px-2.5 py-1 text-xs font-bold tracking-widest uppercase ${BANK_STATUS_CLASS[bankAccount.status]}`}
                >
                  {t(`bankStatus.${bankAccount.status}`)}
                </span>
              </div>
              {bankAccount.status === "rejected" &&
                bankAccount.rejection_reason && (
                  <p className="font-lato text-danger mb-3 text-sm">
                    {bankAccount.rejection_reason}
                  </p>
                )}
              {bankAccount.status === "name_mismatch" && (
                <p className="font-lato text-warning mb-3 text-sm">
                  {t("mismatch", {
                    name: registeredName ?? bankAccount.account_holder,
                  })}
                </p>
              )}
              <dl className="font-lato text-sm">
                <div className="border-border grid grid-cols-[140px_1fr] border-b py-2">
                  <dt className="text-text-muted text-xs">{t("bankName")}</dt>
                  <dd className="text-text-primary">{bankAccount.bank_name}</dd>
                </div>
                <div className="border-border grid grid-cols-[140px_1fr] border-b py-2">
                  <dt className="text-text-muted text-xs">
                    {t("accountHolder")}
                  </dt>
                  <dd className="text-text-primary">
                    {bankAccount.account_holder}
                  </dd>
                </div>
                {bankAccount.bank_holder_name && (
                  <div className="border-border grid grid-cols-[140px_1fr] border-b py-2">
                    <dt className="text-text-muted text-xs">
                      {t("nameAtBank")}
                    </dt>
                    <dd className="text-text-primary">
                      {bankAccount.bank_holder_name}
                    </dd>
                  </div>
                )}
                <div className="grid grid-cols-[140px_1fr] py-2">
                  <dt className="text-text-muted text-xs">
                    {t("accountNumber")}
                  </dt>
                  <dd className="text-text-primary">
                    •••• {bankAccount.account_number_last4}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {registeredName && (
            <p className="font-lato text-text-muted mb-4 text-xs">
              {t.rich("onlyTo", {
                name: registeredName,
                holder: (chunks) => (
                  <span className="text-text-primary">{chunks}</span>
                ),
              })}
            </p>
          )}

          {!editingBank && !bankAccount && (
            <p className="font-lato text-text-muted mb-4 text-sm">
              {t("noBank")}
            </p>
          )}

          {!editingBank ? (
            <button
              type="button"
              className="btn-secondary rounded-md"
              onClick={() => {
                setEditingBank(true);
                setBankError(null);
              }}
            >
              {bankAccount ? t("changeBank") : t("addBank")}
            </button>
          ) : (
            <>
              <p className="font-lato text-text-muted mb-4 text-xs">
                {t("bankWarning")}
              </p>
              <BankAccountFields
                values={bank}
                onChange={(patch) => {
                  setBank((prev) => ({ ...prev, ...patch }));
                  setBankError(null);
                }}
                banks={MALAYSIAN_BANKS}
                existingLast4={bankAccount?.account_number_last4 ?? null}
                idPrefix="org_bank"
                disabled={bankSaving}
              />

              {bankError && (
                <p className="font-lato text-error mb-3 text-sm" role="alert">
                  {bankError}
                </p>
              )}

              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  className="btn-secondary w-full"
                  onClick={() => {
                    setEditingBank(false);
                    setBankError(null);
                  }}
                  disabled={bankSaving}
                >
                  {t("cancel")}
                </button>
                <button
                  type="button"
                  className="btn-primary w-full"
                  onClick={handleBankSave}
                  disabled={bankSaving}
                >
                  {bankSaving ? t("saving") : t("saveBank")}
                </button>
              </div>
            </>
          )}
        </Card>
      )}

      {/* ---- Business verification (read-only) ---- */}
      <Card
        title={t("verification")}
        description={t("verificationHint")}
      >
        <dl className="font-lato mb-4 text-sm">
          <div className="border-border grid grid-cols-[140px_1fr] border-b py-2">
            <dt className="text-text-muted text-xs">{t("entityType")}</dt>
            <dd className="text-text-primary">
              {organization.entity_type
                ? isOneOf(ENTITY_TYPES, organization.entity_type)
                  ? tApply(`entity.${organization.entity_type}.label`)
                  : organization.entity_type
                : "—"}
            </dd>
          </div>
          <div className="border-border grid grid-cols-[140px_1fr] border-b py-2">
            <dt className="text-text-muted text-xs">
              {t("registrationNo")}
            </dt>
            <dd className="text-text-primary">
              {organization.registration_number ?? "—"}
            </dd>
          </div>
          <div className="grid grid-cols-[140px_1fr] py-2">
            <dt className="text-text-muted text-xs">{t("agreement")}</dt>
            <dd className="text-text-primary">
              <AcceptedAgreement version={organization.agreement_version} />
            </dd>
          </div>
        </dl>

        {documents.length > 0 ? (
          <ul className="font-lato text-text-secondary space-y-1 text-sm">
            {documents.map((doc) => (
              <li key={doc.id}>
                <span className="text-text-muted">
                  {isOneOf(DOC_TYPES, doc.doc_type)
                    ? tApply(`docTypes.${doc.doc_type}`)
                    : doc.doc_type}
                  :
                </span>{" "}
                {doc.original_filename ?? t("uploadedDocument")}
              </li>
            ))}
          </ul>
        ) : (
          <p className="font-lato text-text-muted text-sm">
            {t("noDocuments")}
          </p>
        )}

        <p className="font-lato text-text-muted mt-4 text-xs">
          {t("fixedNote")}
        </p>
      </Card>
    </div>
  );
}

function AcceptedAgreement({ version }: { version: string | null }) {
  const t = useTranslations("OrgSettings");
  if (version === null) return <>{t("agreementNotAccepted")}</>;
  const path = acceptedLegalVersionPath("organizerAgreement", version);
  const label = t("agreementAccepted", { version });
  if (path === null) return <>{label}</>;
  return (
    <Link
      href={path}
      target="_blank"
      rel="noopener noreferrer"
      className="modal-trigger-link"
    >
      {label}
    </Link>
  );
}
