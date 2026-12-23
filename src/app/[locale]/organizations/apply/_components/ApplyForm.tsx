"use client";

import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { useEffect, useState } from "react";
import { createClient } from "@/services/supabase/client";
import { composePhone, splitPhone } from "@/lib/contact/phone";
import {
  ORG_ENTITY_TYPES,
  needsRegistrationNumber,
  type OrgEntityType,
} from "@/lib/reference/org-entity";
import {
  type NameAvailability,
  useOrgNameAvailability,
} from "./useOrgNameAvailability";

const LINK_TYPES = [
  { value: "website", label: "Website" },
  { value: "facebook", label: "Facebook" },
  { value: "instagram", label: "Instagram" },
  { value: "x_twitter", label: "X (Twitter)" },
  { value: "youtube", label: "YouTube" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "telegram", label: "Telegram" },
  { value: "other", label: "Other" },
] as const;

interface LinkEntry {
  type: string;
  url: string;
}

type FormStatus = "idle" | "submitting" | "success" | "error";

interface PendingOrg {
  name: string;
}

type EntityType = OrgEntityType;

const ENTITY_TYPES = ORG_ENTITY_TYPES;

type DocTypeLabel =
  | "ssm"
  | "ros"
  | "authorization_letter"
  | "identity_document"
  | "identity_document_individual"
  | "sports_registration"
  | "other";

const DOC_TYPES_BY_ENTITY: Record<
  EntityType,
  { value: string; label: DocTypeLabel }[]
> = {
  sports_body: [
    { value: "other", label: "sports_registration" },
    { value: "authorization_letter", label: "authorization_letter" },
    { value: "identity_document", label: "identity_document" },
  ],
  company: [
    { value: "ssm", label: "ssm" },
    { value: "authorization_letter", label: "authorization_letter" },
    { value: "identity_document", label: "identity_document" },
    { value: "other", label: "other" },
  ],
  society: [
    { value: "ros", label: "ros" },
    { value: "authorization_letter", label: "authorization_letter" },
    { value: "identity_document", label: "identity_document" },
    { value: "other", label: "other" },
  ],
  institution: [
    { value: "authorization_letter", label: "authorization_letter" },
    { value: "identity_document", label: "identity_document" },
    { value: "other", label: "other" },
  ],
  independent: [
    { value: "identity_document", label: "identity_document_individual" },
    { value: "authorization_letter", label: "authorization_letter" },
    { value: "other", label: "other" },
  ],
};

const DOC_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";
const DOC_MAX_BYTES = 5 * 1024 * 1024; // 5MB — also enforced server-side
const MAX_DOCUMENTS = 10;

interface DocumentEntry {
  docType: string;
  file: File;
}

/** A document already on the application being amended. */
export interface ExistingDocument {
  id: string;
  docType: string;
  originalFilename: string | null;
}

/** A rejected application the applicant is amending (#582). */
export interface AmendApplication {
  id: string;
  rejectionReason: string | null;
  name: string;
  description: string | null;
  links: { label: string; url: string }[] | null;
  email: string | null;
  phone: string | null;
  pastTournamentRefs: string | null;
  entityType: EntityType | null;
  registrationNumber: string | null;
  registeredName: string | null;
  documents: ExistingDocument[];
}

// Links are stored with the type's label (see handleSubmit), so map it back.
function linkEntriesFrom(
  links: AmendApplication["links"] | undefined,
): LinkEntry[] {
  return (links ?? []).map((link) => ({
    type: LINK_TYPES.find((t) => t.label === link.label)?.value ?? "other",
    url: link.url,
  }));
}

function kybStoragePath(userId: string, index: number, ext: string): string {
  return `users/${userId}/org-kyb/${Date.now()}-${index}.${ext}`;
}

function isDocTypeLabel(value: string): value is DocTypeLabel {
  return Object.values(DOC_TYPES_BY_ENTITY)
    .flat()
    .some((t) => t.label === value);
}

const NAME_STATUS_TEXT: Record<
  NameAvailability,
  "nameChecking" | "nameAvailable" | "nameTaken" | null
> = {
  idle: null,
  checking: "nameChecking",
  available: "nameAvailable",
  taken: "nameTaken",
  unknown: null,
};

const NAME_STATUS_CLASS: Record<NameAvailability, string> = {
  idle: "text-text-muted",
  checking: "text-text-muted",
  available: "text-success",
  taken: "text-error",
  unknown: "text-text-muted",
};

export default function ApplyForm({ amend }: { amend?: AmendApplication }) {
  const router = useRouter();
  const t = useTranslations("OrgApply");
  const linkLabel = (type: (typeof LINK_TYPES)[number]) =>
    type.value === "website" || type.value === "other"
      ? t(`linkTypes.${type.value}`)
      : type.label;
  const docTypeLabel = (docType: string) =>
    isDocTypeLabel(docType) ? t(`docTypes.${docType}`) : docType;
  const [name, setName] = useState(amend?.name ?? "");
  const nameAvailability = useOrgNameAvailability(name);
  const [description, setDescription] = useState(amend?.description ?? "");
  const [links, setLinks] = useState<LinkEntry[]>(() =>
    linkEntriesFrom(amend?.links),
  );
  const [email, setEmail] = useState(amend?.email ?? "");
  const initialPhone = splitPhone(amend?.phone ?? null);
  const [phoneCode, setPhoneCode] = useState(initialPhone.countryCode);
  const [phoneNumber, setPhoneNumber] = useState(initialPhone.number);
  const [pastTournamentRefs, setPastTournamentRefs] = useState(
    amend?.pastTournamentRefs ?? "",
  );
  const [entityType, setEntityType] = useState<EntityType>(
    amend?.entityType ?? "company",
  );
  const [registrationNumber, setRegistrationNumber] = useState(
    amend?.registrationNumber ?? "",
  );
  const [registeredName, setRegisteredName] = useState(
    amend?.registeredName ?? "",
  );
  const [keptDocuments, setKeptDocuments] = useState<ExistingDocument[]>(
    amend?.documents ?? [],
  );
  const [documents, setDocuments] = useState<DocumentEntry[]>([]);
  const [agreementAccepted, setAgreementAccepted] = useState(false);
  const [status, setStatus] = useState<FormStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingOrg, setPendingOrg] = useState<PendingOrg | null>(null);
  const [countdown, setCountdown] = useState(5);

  useEffect(() => {
    if (status !== "success") return;
    if (countdown <= 0) {
      router.push("/my/organizations/applications");
      return;
    }
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [status, countdown, router]);

  function addLink() {
    setLinks((prev) => [...prev, { type: "website", url: "" }]);
  }

  function removeLink(index: number) {
    setLinks((prev) => prev.filter((_, i) => i !== index));
  }

  function updateLink(index: number, field: keyof LinkEntry, value: string) {
    setLinks((prev) =>
      prev.map((link, i) => (i === index ? { ...link, [field]: value } : link)),
    );
  }

  const entityConfig = {
    registrationLabel:
      entityType === "independent"
        ? null
        : t(`entity.${entityType}.registrationLabel`),
    registrationRequired: needsRegistrationNumber(entityType),
    registeredNameLabel: t(`entity.${entityType}.registeredNameLabel`),
    registeredNameHint: t(`entity.${entityType}.registeredNameHint`),
    docLabel: t(`entity.${entityType}.docLabel`),
  };

  function addDocuments(files: FileList | null) {
    if (!files || files.length === 0) return;
    const defaultType = DOC_TYPES_BY_ENTITY[entityType][0].value;
    const accepted: DocumentEntry[] = [];

    for (const file of Array.from(files)) {
      if (file.size > DOC_MAX_BYTES) {
        setErrorMessage(t("fileTooBig", { file: file.name }));
        continue;
      }
      accepted.push({ docType: defaultType, file });
    }

    setDocuments((prev) =>
      [...prev, ...accepted].slice(0, MAX_DOCUMENTS - keptDocuments.length),
    );
  }

  function removeKeptDocument(id: string) {
    setKeptDocuments((prev) => prev.filter((doc) => doc.id !== id));
  }

  function removeDocument(index: number) {
    setDocuments((prev) => prev.filter((_, i) => i !== index));
  }

  function updateDocumentType(index: number, docType: string) {
    setDocuments((prev) =>
      prev.map((doc, i) => (i === index ? { ...doc, docType } : doc)),
    );
  }

  // Mirrors the entity rule the API and the RPC both enforce, so the applicant
  // is told what's missing before a round trip and an upload.
  function missingRequiredDocument(): string | null {
    if (documents.length + keptDocuments.length === 0)
      return t("uploadDoc", { doc: entityConfig.docLabel });
    const types = [
      ...keptDocuments.map((d) => d.docType),
      ...documents.map((d) => d.docType),
    ];
    if (entityType === "sports_body" || entityType === "institution") {
      return null;
    }
    if (entityType === "independent") {
      return types.some(
        (t) => t === "identity_document" || t === "authorization_letter",
      )
        ? null
        : t("includeIdentity");
    }
    const required = entityType === "company" ? "ssm" : "ros";
    return types.includes(required)
      ? null
      : t("includeDoc", { doc: entityConfig.docLabel });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (status === "submitting") return;

    if (nameAvailability === "taken") {
      setErrorMessage(t("nameTaken"));
      setStatus("error");
      return;
    }

    if (entityConfig.registrationRequired && !registrationNumber.trim()) {
      setErrorMessage(
        t("registrationRequired", {
          label: entityConfig.registrationLabel ?? "",
        }),
      );
      setStatus("error");
      return;
    }

    if (!registeredName.trim()) {
      setErrorMessage(t(`entity.${entityType}.registeredNameRequired`));
      setStatus("error");
      return;
    }

    const documentError = missingRequiredDocument();
    if (documentError) {
      setErrorMessage(documentError);
      setStatus("error");
      return;
    }

    setStatus("submitting");
    setErrorMessage(null);

    const filteredLinks = links
      .filter((l) => l.url.trim() !== "")
      .map((l) => ({
        url: l.url.trim(),
        label: LINK_TYPES.find((lt) => lt.value === l.type)?.label ?? l.type,
      }));

    try {
      // Documents go browser→storage first; the POST registers their paths.
      // Storage RLS confines the write to this user's own folder, and the API
      // re-checks the prefix before recording anything. A submit that fails
      // after this point leaves the objects behind — the same trade-off the OKU
      // upload makes, and cheaper than a cleanup job for a rare case.
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        setErrorMessage(t("sessionExpired"));
        setStatus("error");
        return;
      }

      const uploaded: {
        doc_type: string;
        storage_path: string;
        original_filename: string;
      }[] = [];

      for (const [index, doc] of documents.entries()) {
        const ext = doc.file.name.split(".").pop()?.toLowerCase() ?? "bin";
        // The folder segment must be the users.id the storage policy compares
        // against via auth.uid(). users.id is the auth id, so the session
        // user's id is that folder for every account, which is every caller
        // that can reach this form.
        const path = kybStoragePath(user.id, index, ext);
        const { error: uploadError } = await supabase.storage
          .from("organization-documents")
          .upload(path, doc.file, { upsert: true });

        if (uploadError) {
          setErrorMessage(t("uploadFailed", { file: doc.file.name }));
          setStatus("error");
          return;
        }

        uploaded.push({
          doc_type: doc.docType,
          storage_path: path,
          original_filename: doc.file.name,
        });
      }

      const fields = {
        name: name.trim(),
        description: description.trim() || null,
        links: filteredLinks.length > 0 ? filteredLinks : null,
        email: email.trim(),
        phone: composePhone(phoneCode, phoneNumber),
        past_tournament_refs: pastTournamentRefs.trim() || null,
        entity_type: entityType,
        registration_number:
          entityType === "independent"
            ? null
            : registrationNumber.trim() || null,
        registered_name: registeredName.trim(),
        // The version this is recorded against is the server's, not ours.
        agreement_accepted: agreementAccepted,
      };

      const res = amend
        ? await fetch(`/api/v1/organizations/applications/${amend.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...fields,
              keep_document_ids: keptDocuments.map((d) => d.id),
              new_documents: uploaded,
            }),
          })
        : await fetch("/api/v1/organizations/applications", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...fields,
              documents: uploaded,
            }),
          });

      const json = await res.json();

      if (res.ok) {
        setPendingOrg({ name: json.data.name });
        setStatus("success");
      } else {
        setErrorMessage(json.error?.message ?? t("submitFailed"));
        setStatus("error");
      }
    } catch {
      setErrorMessage(t("networkError"));
      setStatus("error");
    }
  }

  if (status === "success" && pendingOrg) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <div className="bg-warning-bg mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full text-3xl">
          ⏳
        </div>
        <h1 className="font-cinzel text-text-primary mb-2 text-xl font-semibold">
          {amend ? t("resubmitted") : t("submitted")}
        </h1>
        <p className="font-lato text-text-secondary mb-2 text-sm">
          {t.rich("underReview", {
            name: pendingOrg.name,
            strong: (chunks) => (
              <strong className="text-text-primary">{chunks}</strong>
            ),
          })}
        </p>
        <p className="font-lato text-text-muted mb-8 text-xs">
          {t("reviewTime")}
        </p>
        <div className="flex flex-col gap-3">
          <button
            onClick={() => router.push("/my/organizations/applications")}
            className="btn-primary w-full rounded-md"
          >
            {t("viewOrganizations")}
            <span className="font-lato ml-2 text-xs opacity-70">
              {t("countdown", { seconds: countdown })}
            </span>
          </button>
          <button
            onClick={() => router.push("/")}
            className="btn-secondary w-full rounded-md"
          >
            {t("backToTournaments")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg">
      <div className="mb-6">
        <h1 className="font-cinzel text-text-primary text-xl font-semibold tracking-wider">
          {amend ? t("amendHeading") : t("heading")}
        </h1>
        <p className="font-lato text-text-muted mt-1 text-sm">
          {amend ? t("amendIntro") : t("intro")}
        </p>
      </div>

      {amend?.rejectionReason && (
        <div className="bg-danger/10 border-danger/20 mb-6 rounded-lg border p-4">
          <p className="font-lato text-danger mb-1 text-xs font-semibold tracking-wide uppercase">
            {t("whyDeclined")}
          </p>
          <p className="font-lato text-text-primary text-sm">
            {amend.rejectionReason}
          </p>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-5">
        {/* Organization Name */}
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="org_name"
            className="font-lato text-text-secondary text-sm font-medium"
          >
            {t("orgName")} <span className="text-error">*</span>
          </label>
          <input
            id="org_name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("orgNamePlaceholder")}
            required
            aria-invalid={nameAvailability === "taken"}
            aria-describedby="org_name_status"
            className={`bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none ${nameAvailability === "taken" ? "border-error" : "border-border"}`}
          />
          <p
            id="org_name_status"
            aria-live="polite"
            className={`font-lato min-h-4 text-xs ${NAME_STATUS_CLASS[nameAvailability]}`}
          >
            {NAME_STATUS_TEXT[nameAvailability] &&
              t(NAME_STATUS_TEXT[nameAvailability])}
          </p>
        </div>

        {/* Description */}
        <div className="flex flex-col gap-1.5">
          <label className="font-lato text-text-secondary text-sm font-medium">
            {t("description")}
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
            rows={3}
            className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full resize-y rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
          />
        </div>

        {/* Links */}
        <div className="flex flex-col gap-1.5">
          <label className="font-lato text-text-secondary text-sm font-medium">
            {t("links")}
          </label>
          <div className="flex flex-col gap-2">
            {links.map((link, index) => (
              <div key={index} className="flex items-center gap-2">
                <select
                  value={link.type}
                  aria-label={t("linkType", { index: index + 1 })}
                  onChange={(e) => updateLink(index, "type", e.target.value)}
                  className="border-border bg-bg-raised font-lato text-text-primary focus:border-gold-bright w-36 shrink-0 cursor-pointer appearance-none rounded-md border px-2 py-2.5 text-sm transition-colors focus:outline-none"
                >
                  {LINK_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>
                      {linkLabel(type)}
                    </option>
                  ))}
                </select>
                <input
                  type="url"
                  value={link.url}
                  onChange={(e) => updateLink(index, "url", e.target.value)}
                  placeholder="https://..."
                  className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright flex-1 rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => removeLink(index)}
                  className="border-border text-text-muted hover:border-danger hover:text-danger hover:bg-danger-bg flex h-10 w-9 shrink-0 items-center justify-center rounded-md border text-base transition-colors"
                  aria-label={t("removeLink")}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addLink}
            className="font-lato text-gold-bright border-border hover:border-gold-bright hover:bg-gold-ghost self-start rounded-md border border-dashed px-3 py-2 text-sm font-medium transition-colors"
          >
            {t("addLink")}
          </button>
        </div>

        {/* Contact info */}
        <div className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="font-lato text-text-secondary text-sm font-medium">
              {t("email")} <span className="text-error">*</span>
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="chess@org.com"
              required
              className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="font-lato text-text-secondary text-sm font-medium">
              {t("phone")}
            </label>
            <div className="flex gap-2">
              <div className="flex w-24 shrink-0 items-center gap-1">
                <span className="font-lato text-text-secondary text-sm">+</span>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={phoneCode}
                  onChange={(e) => setPhoneCode(e.target.value)}
                  placeholder="60"
                  maxLength={4}
                  aria-label={t("phoneCountryCode")}
                  className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
                />
              </div>
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="12-345 6789"
                aria-label={t("phoneNumber")}
                className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Past tournament references */}
        <div className="flex flex-col gap-1.5">
          <label className="font-lato text-text-secondary text-sm font-medium">
            {t("pastRefs")}
          </label>
          <textarea
            value={pastTournamentRefs}
            onChange={(e) => setPastTournamentRefs(e.target.value)}
            placeholder={t("pastRefsPlaceholder")}
            rows={3}
            className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full resize-y rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
          />
          <p className="font-lato text-text-muted text-xs">
            {t("pastRefsHint")}
          </p>
        </div>

        {/* Entity & verification documents */}
        <fieldset className="border-border rounded-md border p-4">
          <legend className="font-cinzel text-text-primary px-2 text-sm font-semibold tracking-wider">
            {t("entityDocs")}
          </legend>
          <p className="font-lato text-text-muted mb-4 text-xs">
            {t("entityIntro")}
          </p>

          <div className="mb-4 flex flex-col gap-2">
            {ENTITY_TYPES.map((type) => (
              <label
                key={type}
                className="font-lato text-text-secondary flex cursor-pointer items-start gap-2 text-sm"
              >
                <input
                  type="radio"
                  name="entity_type"
                  value={type}
                  checked={entityType === type}
                  onChange={() => {
                    setEntityType(type);
                    setErrorMessage(null);
                  }}
                  className="mt-1"
                />
                <span>
                  {t(`entity.${type}.label`)}
                  <span className="text-text-muted block text-xs">
                    {t(`entity.${type}.hint`)}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {entityConfig.registrationLabel && (
            <div className="mb-4 flex flex-col gap-1.5">
              <label
                className="font-lato text-text-secondary text-sm font-medium"
                htmlFor="registration_number"
              >
                {entityConfig.registrationLabel}{" "}
                {entityConfig.registrationRequired && (
                  <span className="text-error">*</span>
                )}
              </label>
              <input
                id="registration_number"
                type="text"
                value={registrationNumber}
                onChange={(e) => {
                  setRegistrationNumber(e.target.value);
                  setErrorMessage(null);
                }}
                placeholder={t("registrationPlaceholder")}
                maxLength={100}
                className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
              />
            </div>
          )}

          <div className="mb-4 flex flex-col gap-1.5">
            <label
              className="font-lato text-text-secondary text-sm font-medium"
              htmlFor="registered_name"
            >
              {entityConfig.registeredNameLabel}{" "}
              <span className="text-error">*</span>
            </label>
            <input
              id="registered_name"
              type="text"
              value={registeredName}
              onChange={(e) => {
                setRegisteredName(e.target.value);
                setErrorMessage(null);
              }}
              maxLength={255}
              aria-describedby="registered_name_hint"
              className="border-border bg-bg-raised font-lato text-text-primary placeholder:text-text-disabled focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none"
            />
            <p
              id="registered_name_hint"
              className="font-lato text-text-muted text-xs"
            >
              {entityConfig.registeredNameHint}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <label
              className="font-lato text-text-secondary text-sm font-medium"
              htmlFor="kyb_documents"
            >
              {t("verificationDocs")} <span className="text-error">*</span>
            </label>

            {keptDocuments.map((doc) => (
              <div key={doc.id} className="flex items-center gap-2">
                <span className="font-lato text-text-muted w-44 shrink-0 text-sm">
                  {docTypeLabel(doc.docType)}
                </span>
                <span className="font-lato text-text-secondary flex-1 truncate text-sm">
                  {doc.originalFilename ?? t("uploadedDocument")}
                </span>
                <button
                  type="button"
                  onClick={() => removeKeptDocument(doc.id)}
                  className="border-border text-text-muted hover:border-danger hover:text-danger hover:bg-danger-bg flex h-10 w-9 shrink-0 items-center justify-center rounded-md border text-base transition-colors"
                  aria-label={t("removeFile", {
                    file: doc.originalFilename ?? t("uploadedDocument"),
                  })}
                >
                  ×
                </button>
              </div>
            ))}

            {documents.map((doc, index) => (
              <div key={index} className="flex items-center gap-2">
                <select
                  value={doc.docType}
                  aria-label={t("docTypeFor", { file: doc.file.name })}
                  onChange={(e) => updateDocumentType(index, e.target.value)}
                  className="border-border bg-bg-raised font-lato text-text-primary focus:border-gold-bright w-44 shrink-0 cursor-pointer appearance-none rounded-md border px-2 py-2.5 text-sm transition-colors focus:outline-none"
                >
                  {DOC_TYPES_BY_ENTITY[entityType].map((type) => (
                    <option key={type.value} value={type.value}>
                      {t(`docTypes.${type.label}`)}
                    </option>
                  ))}
                </select>
                <span className="font-lato text-text-secondary flex-1 truncate text-sm">
                  {doc.file.name}
                </span>
                <button
                  type="button"
                  onClick={() => removeDocument(index)}
                  className="border-border text-text-muted hover:border-danger hover:text-danger hover:bg-danger-bg flex h-10 w-9 shrink-0 items-center justify-center rounded-md border text-base transition-colors"
                  aria-label={t("removeFile", { file: doc.file.name })}
                >
                  ×
                </button>
              </div>
            ))}

            <input
              id="kyb_documents"
              type="file"
              multiple
              accept={DOC_ACCEPT}
              aria-label={t("verificationDocsInput")}
              disabled={
                documents.length + keptDocuments.length >= MAX_DOCUMENTS
              }
              onChange={(e) => {
                addDocuments(e.target.files);
                // Reset so re-picking the same file fires onChange again.
                e.target.value = "";
              }}
              className="font-lato text-text-secondary text-sm"
            />
            <p className="font-lato text-text-muted text-xs">
              {t("docHint", { doc: entityConfig.docLabel })}
            </p>
          </div>
        </fieldset>

        {/* Organizer Agreement */}
        <div className="check-row">
          <input
            id="agreement"
            type="checkbox"
            className="checkbox"
            checked={agreementAccepted}
            onChange={(e) => setAgreementAccepted(e.target.checked)}
            aria-label={t("agreementAria")}
          />
          <label className="check-label" htmlFor="agreement">
            {t.rich("agreement", {
              link: (chunks) => (
                <Link
                  href="/organizer-agreement"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="modal-trigger-link"
                >
                  {chunks}
                </Link>
              ),
            })}
          </label>
        </div>
        <p className="font-lato text-text-muted -mt-3 text-xs">
          {t("agreementHint")}
        </p>

        {/* Error */}
        {status === "error" && errorMessage && (
          <p className="font-lato text-error text-center text-sm">
            {errorMessage}
          </p>
        )}

        {/* Submit */}
        <button
          type="submit"
          disabled={status === "submitting" || !agreementAccepted}
          className="btn-primary w-full rounded-md"
        >
          {status === "submitting"
            ? t("submitting")
            : amend
              ? t("resubmit")
              : t("submit")}
        </button>
      </form>
    </div>
  );
}
