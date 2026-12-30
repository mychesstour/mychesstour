"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import { Link } from "@/i18n/navigation";
import type { PlayerProfile, Gender } from "@/app/[locale]/profile/types";
import IdentityDocumentFields, {
  EMPTY_IDENTITY,
  useIdentityLabel,
} from "@/components/IdentityDocumentFields";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import {
  checkIdentityDocument,
  lastFour,
  type IdentityDocument,
  type IdentityProblem,
} from "@/lib/identity/document";
import {
  errorAttributes,
  FORM_ERROR,
  useShowFirstError,
} from "@/lib/forms/first-error";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { countryName } from "@/lib/reference/countries";
import { FIDE_ID_UNLISTED } from "@/lib/reference/fide";
import { MCF_ID_UNLISTED } from "@/lib/reference/mcf";
import { createClient } from "@/services/supabase/client";
import OkuVerificationCard from "./OkuVerificationCard";
import HelpersCard from "./HelpersCard";
import { broadcastAvatar } from "@/lib/auth/avatar-cache";
import { useAuthStore } from "@/stores/auth-store";
import { intlLocale } from "@/i18n/locales";
import { AVATAR_BUCKET, avatarUrl } from "@/lib/storage/avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const GENDERS: Gender[] = ["male", "female"];

const LONG_DATE: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "long",
  year: "numeric",
};

type EditForm = {
  date_of_birth: string;
  gender: Gender | "";
  nationality: string;
  fide_id: string;
  national_rating_id: string;
};

interface ProfileFieldProps {
  label: string;
  value: string;
}

function ProfileField({ label, value }: ProfileFieldProps) {
  return (
    <div className="border-border flex flex-col gap-0.5 border-b py-3 last:border-b-0">
      <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
        {label}
      </span>
      <span className="font-lato text-text-body text-sm">{value || "—"}</span>
    </div>
  );
}

interface LockedFieldProps {
  label: string;
  value: string;
}

function LockedField({ label, value }: LockedFieldProps) {
  const t = useTranslations("Settings");
  return (
    <div className="bg-bg-sunken border-border mb-4 rounded-md border px-4 py-3">
      <p className="font-cinzel text-gold-dim mb-1 text-xs font-semibold tracking-widest uppercase">
        {label}
      </p>
      <p className="font-lato text-text-secondary text-sm">{value || "—"}</p>
      <p className="font-lato text-text-muted mt-1 text-xs">
        {t("contactToChange", { email: SUPPORT_EMAIL })}
      </p>
    </div>
  );
}

interface SectionCardProps {
  title: string;
  children: React.ReactNode;
}

function SectionCard({ title, children }: SectionCardProps) {
  return (
    <div className="card p-6">
      <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
        {title}
      </h2>
      {children}
    </div>
  );
}

interface Props {
  profile: PlayerProfile;
}

export default function ProfileClient({ profile }: Props) {
  const t = useTranslations("Settings");
  const tChess = useTranslations("Chess");
  const tCommon = useTranslations("Common");
  const tIdentity = useTranslations("Identity");
  const tClaim = useTranslations("ClaimProfile");
  const identityLabel = useIdentityLabel();
  const locale = useLocale();
  const calendarDate = (date: string) =>
    new Date(date + "T00:00:00").toLocaleDateString(
      intlLocale(locale),
      LONG_DATE,
    );
  const genderLabel = (gender: Gender) => tChess(`gender.${gender}`);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [formRef, showFirstError] = useShowFirstError<HTMLFormElement>();
  const [current, setCurrent] = useState<PlayerProfile>(profile);
  const [confirmFields, setConfirmFields] = useState<string[] | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState<EditForm>({
    date_of_birth: profile.date_of_birth ?? "",
    gender: profile.gender ?? "",
    nationality: profile.nationality ?? "",
    fide_id: String(profile.fide_id ?? ""),
    national_rating_id: String(profile.national_rating_id ?? ""),
  });
  const [identity, setIdentity] = useState(EMPTY_IDENTITY);
  const [identityProblem, setIdentityProblem] =
    useState<IdentityProblem | null>(null);
  const [unlistedFideId, setUnlistedFideId] = useState<string | null>(null);
  const [unlistedMcfId, setUnlistedMcfId] = useState<string | null>(null);
  const fideIdUnchanged =
    current.fide_id != null && form.fide_id === String(current.fide_id);
  const fideIdUnconfirmed =
    current.fide_id != null && !current.fide_rating_verified;
  const acceptUnlistedFideId =
    !fideIdUnchanged && form.fide_id !== "" && form.fide_id === unlistedFideId;
  const mcfIdUnchanged =
    current.national_rating_id != null &&
    form.national_rating_id === String(current.national_rating_id);
  const mcfIdUnconfirmed =
    current.national_rating_id != null && !current.national_rating_verified;
  const acceptUnlistedMcfId =
    !mcfIdUnchanged &&
    form.national_rating_id !== "" &&
    form.national_rating_id === unlistedMcfId;

  // Set-once fields are editable only while still null at load time; once a
  // value exists they are locked (changing requires support). Derived from the
  // original prop so a value set during this session stays consistent.
  const canEditDob = profile.date_of_birth == null;
  const canEditGender = profile.gender == null;
  const canEditNationality = profile.nationality == null;
  const canEditFideId = !profile.fide_rating_verified;
  const canEditMcfId = !profile.national_rating_verified;
  const canEditIdentity = current.id_type == null;

  function handleEdit() {
    setEditing(true);
    setSaveError(null);
    setSaveSuccess(false);
  }

  function handleAvatarClick() {
    fileInputRef.current?.click();
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!["image/jpeg", "image/png"].includes(file.type)) {
      setSaveError(t("photoType"));
      e.target.value = "";
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setSaveError(t("photoSize"));
      e.target.value = "";
      return;
    }

    setSaveError(null);
    setRemoveAvatar(false);
    setAvatarFile(file);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const result = ev.target?.result;
      if (typeof result === "string") setAvatarPreview(result);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  }

  function handleRemoveAvatar() {
    setSaveError(null);
    setAvatarFile(null);
    setAvatarPreview(null);
    setRemoveAvatar(true);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleCancel() {
    setEditing(false);
    setSaveError(null);
    setAvatarFile(null);
    setAvatarPreview(null);
    setRemoveAvatar(false);
    setIdentity(EMPTY_IDENTITY);
    setIdentityProblem(null);
    setForm({
      date_of_birth: current.date_of_birth ?? "",
      gender: current.gender ?? "",
      nationality: current.nationality ?? "",
      fide_id: String(current.fide_id ?? ""),
      national_rating_id: String(current.national_rating_id ?? ""),
    });
  }

  // Set-once fields that the user is about to fill in for the first time —
  // once saved these become locked, so we ask for confirmation first.
  function getLockingFields() {
    const fields: string[] = [];
    if (canEditDob && form.date_of_birth) fields.push(t("dateOfBirth"));
    if (canEditGender && form.gender) fields.push(t("gender"));
    if (canEditNationality && form.nationality.trim())
      fields.push(t("nationality"));
    if (canEditIdentity && identity.id_type) fields.push(tIdentity("document"));
    if (
      canEditFideId &&
      form.fide_id &&
      !fideIdUnchanged &&
      !acceptUnlistedFideId
    )
      fields.push(t("fideId"));
    if (
      canEditMcfId &&
      form.national_rating_id &&
      !mcfIdUnchanged &&
      !acceptUnlistedMcfId
    )
      fields.push(t("mcfId"));
    return fields;
  }

  function readIdentity() {
    return checkIdentityDocument(identity, {
      date_of_birth: current.date_of_birth ?? (form.date_of_birth || null),
      nationality: current.nationality ?? (form.nationality || null),
    });
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setIdentityProblem(null);
    if (canEditIdentity && identity.id_type) {
      const check = readIdentity();
      if (!check.ok) {
        setIdentityProblem(check.problem);
        setSaveError(null);
        showFirstError();
        return;
      }
    }
    const locking = getLockingFields();
    if (locking.length > 0) {
      setConfirmFields(locking);
      return;
    }
    void doSave();
  }

  async function doSave() {
    setConfirmFields(null);
    setSaving(true);
    setSaveError(null);
    setSaveSuccess(false);

    // Only send set-once fields that were still null at load. title and
    // national_rating are never editable and are never sent; OKU verification
    // is handled separately via its own upload flow.
    const payload: Record<string, unknown> = {};
    if (canEditDob) payload.date_of_birth = form.date_of_birth || null;
    if (canEditGender) payload.gender = form.gender || null;
    if (canEditNationality)
      payload.nationality = form.nationality.trim() || null;
    let newIdentity: IdentityDocument | null = null;
    if (canEditIdentity && identity.id_type) {
      Object.assign(payload, identity);
      const check = readIdentity();
      if (check.ok) newIdentity = check.document;
    }
    if (canEditFideId && !fideIdUnchanged)
      payload.fide_id = form.fide_id ? parseInt(form.fide_id, 10) : null;
    if (canEditFideId && acceptUnlistedFideId)
      payload.accept_unlisted_fide_id = true;
    if (canEditMcfId && !mcfIdUnchanged)
      payload.national_rating_id = form.national_rating_id
        ? parseInt(form.national_rating_id, 10)
        : null;
    if (canEditMcfId && acceptUnlistedMcfId)
      payload.accept_unlisted_national_rating_id = true;

    // Tracks the avatar value to apply locally on success: undefined = no
    // change, null = removed, string = newly uploaded URL.
    let nextAvatarUrl: string | null | undefined = undefined;
    const supabase = createClient();

    try {
      // Upload the new avatar to storage first; its object path is what the
      // PATCH request persists on the user record.
      if (avatarFile) {
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          setSaveError(t("sessionExpired"));
          showFirstError();
          return;
        }

        const ext = avatarFile.name.split(".").pop();
        // current.player_id is the player row the avatar belongs to
        // (players.avatar_path); the storage policy lets the account write
        // only into that player's folder. The getUser() call above is kept
        // only as the session-liveness check.
        const path = `players/${current.player_id}/${Date.now()}.${ext}`;
        // The path is unique per upload, so the bytes are safely immutable and
        // never need revalidating until the URL itself changes.
        const { error: uploadError } = await supabase.storage
          .from(AVATAR_BUCKET)
          .upload(path, avatarFile, {
            upsert: true,
            cacheControl: "31536000",
          });

        if (uploadError) {
          setSaveError(t("uploadFailed"));
          showFirstError();
          return;
        }

        nextAvatarUrl = avatarUrl(path);
        payload.avatar_path = path;
      } else if (removeAvatar && current.avatar_url) {
        // Clearing the avatar; the server deletes the old storage object.
        nextAvatarUrl = null;
        payload.avatar_path = null;
      }

      const res = await fetch("/api/v1/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (!res.ok) {
        if (data.error?.code === FIDE_ID_UNLISTED)
          setUnlistedFideId(form.fide_id);
        if (data.error?.code === MCF_ID_UNLISTED)
          setUnlistedMcfId(form.national_rating_id);
        setSaveError(data.error?.message ?? tCommon("somethingWentWrong"));
        showFirstError();
        return;
      }

      setCurrent({
        ...current,
        ...(canEditDob && {
          date_of_birth: payload.date_of_birth as string | null,
        }),
        ...(canEditGender && { gender: payload.gender as Gender | null }),
        ...(canEditNationality && {
          nationality: payload.nationality as string | null,
        }),
        ...(newIdentity && {
          id_type: newIdentity.id_type,
          id_last4: lastFour(newIdentity.number),
        }),
        ...(canEditFideId &&
          !fideIdUnchanged && {
            fide_id: payload.fide_id as number | null,
            fide_rating_verified:
              payload.fide_id != null && !acceptUnlistedFideId,
          }),
        ...(canEditMcfId &&
          !mcfIdUnchanged && {
            national_rating_id: payload.national_rating_id as number | null,
            national_rating_verified:
              payload.national_rating_id != null && !acceptUnlistedMcfId,
          }),
        ...(nextAvatarUrl !== undefined && { avatar_url: nextAvatarUrl }),
      });

      // The avatar changed: update the shared store (instant navbar update in
      // this tab) and broadcast to other tabs. The DB (players.avatar_path) is the
      // source of truth, so there's no JWT to refresh.
      if (nextAvatarUrl !== undefined) {
        useAuthStore.getState().setAvatar(nextAvatarUrl);
        const userId = useAuthStore.getState().user?.id;
        if (userId) broadcastAvatar(userId, nextAvatarUrl);
      }

      setAvatarFile(null);
      setAvatarPreview(null);
      setRemoveAvatar(false);
      setIdentity(EMPTY_IDENTITY);
      setSaveSuccess(true);
      setEditing(false);
    } catch {
      setSaveError(tCommon("networkError"));
      showFirstError();
    } finally {
      setSaving(false);
    }
  }

  const initials =
    `${current.first_name[0] ?? ""}${current.last_name[0] ?? ""}`.toUpperCase() ||
    current.email[0]?.toUpperCase() ||
    "?";

  const fullName = [current.first_name, current.last_name]
    .filter(Boolean)
    .join(" ");

  // Avatar shown in the edit form: a freshly picked file preview wins, then the
  // saved avatar unless the user has chosen to remove it.
  const shownAvatar =
    avatarPreview ?? (removeAvatar ? null : current.avatar_url);

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      {/* Header */}
      <div className="mb-8 flex items-center gap-5">
        <div className="bg-gold-ghost border-gold-muted font-cinzel text-gold-bright relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 text-xl font-semibold">
          {current.avatar_url ? (
            <Image
              src={current.avatar_url}
              alt={t("avatar", { name: fullName || t("profile") })}
              fill
              unoptimized
              className="object-cover"
            />
          ) : (
            initials
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="font-cinzel text-text-primary text-2xl leading-tight font-bold tracking-wide">
            {fullName}
          </h1>
          <p className="font-lato text-text-muted mt-0.5 text-sm">
            {current.email}
          </p>
          {current.title && (
            <span className="font-cinzel bg-info-bg text-info border-info-border mt-1.5 inline-block rounded border px-2 py-0.5 text-xs font-bold tracking-widest uppercase">
              {current.title}
            </span>
          )}
        </div>
        {!editing && (
          <button
            onClick={handleEdit}
            className="btn-secondary shrink-0 px-4 py-2 text-xs"
          >
            {t("editProfile")}
          </button>
        )}
      </div>

      {saveSuccess && (
        <div className="border-success-border bg-success-bg mb-5 flex items-center gap-2 rounded-md border px-4 py-2.5">
          <span className="text-success text-sm">&#10003;</span>
          <p className="font-lato text-success text-sm">{t("updated")}</p>
        </div>
      )}

      {editing ? (
        <form ref={formRef} onSubmit={handleSave} noValidate>
          {saveError && (
            <div {...FORM_ERROR} className="error-banner mb-5" role="alert">
              <span className="mt-px shrink-0 text-sm">&#9888;</span>
              <p className="error-text">{saveError}</p>
            </div>
          )}

          {/* Personal Info */}
          <div className="card mb-4 p-6">
            <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
              {t("personal")}
            </h2>

            {/* Avatar upload */}
            <div className="avatar-upload-wrap">
              <div
                className="avatar-preview"
                role="button"
                tabIndex={0}
                aria-label={t("uploadPhoto")}
                onClick={handleAvatarClick}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleAvatarClick();
                  }
                }}
              >
                {shownAvatar ? (
                  <Image
                    src={shownAvatar}
                    alt={t("photoPreview")}
                    fill
                    unoptimized
                    className="rounded-full object-cover"
                  />
                ) : (
                  initials
                )}
                <div className="avatar-overlay">
                  <span className="avatar-overlay-text">
                    {t.rich(
                      shownAvatar ? "changePhoto" : "uploadPhotoOverlay",
                      {
                        br: () => <br />,
                      },
                    )}
                  </span>
                </div>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png"
                className="sr-only"
                onChange={handleFileChange}
                aria-label={t("photoInput")}
              />
              <p className="avatar-hint">{t("photoHint")}</p>
              {shownAvatar && (
                <button
                  type="button"
                  className="font-lato text-error cursor-pointer text-xs underline underline-offset-2 hover:opacity-80"
                  onClick={handleRemoveAvatar}
                >
                  {t("removePhoto")}
                </button>
              )}
            </div>

            {/* Read-only name + email */}
            <div className="bg-bg-sunken border-border mb-4 rounded-md border px-4 py-3">
              <p className="font-cinzel text-gold-dim mb-1 text-xs font-semibold tracking-widest uppercase">
                {t("nameEmail")}
              </p>
              <p className="font-lato text-text-secondary text-sm">
                {fullName} · {current.email}
              </p>
              <p className="font-lato text-text-muted mt-1 text-xs">
                {t("contactToChangeNameEmail", { email: SUPPORT_EMAIL })}
              </p>
            </div>

            {/* Date of Birth */}
            {canEditDob ? (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="dob">
                    {t("dateOfBirth")}
                  </label>
                  <span className="label-optional">{t("optional")}</span>
                </div>
                <input
                  id="dob"
                  className="input"
                  type="date"
                  value={form.date_of_birth}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, date_of_birth: e.target.value }))
                  }
                />
              </div>
            ) : (
              <LockedField
                label={t("dateOfBirth")}
                value={
                  current.date_of_birth
                    ? calendarDate(current.date_of_birth)
                    : ""
                }
              />
            )}

            {/* Gender */}
            {canEditGender ? (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="gender">
                    {t("gender")}
                  </label>
                  <span className="label-optional">{t("optional")}</span>
                </div>
                <select
                  id="gender"
                  className="input"
                  value={form.gender}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      gender: e.target.value as Gender | "",
                    }))
                  }
                >
                  <option value="">{t("select")}</option>
                  {GENDERS.map((value) => (
                    <option key={value} value={value}>
                      {genderLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <LockedField
                label={t("gender")}
                value={current.gender ? genderLabel(current.gender) : ""}
              />
            )}

            {/* Nationality */}
            {canEditNationality ? (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="nationality">
                    {t("nationality")}
                  </label>
                  <span className="label-optional">{t("optional")}</span>
                </div>
                <CountryDropdown
                  id="nationality"
                  placeholder={t("selectCountry")}
                  defaultValue={form.nationality || undefined}
                  onChange={(c) =>
                    setForm((f) => ({ ...f, nationality: c.alpha2 }))
                  }
                  {...errorAttributes(
                    "profile-id-error",
                    identityProblem === "nationality",
                  )}
                />
              </div>
            ) : (
              <LockedField
                label={t("nationality")}
                value={countryName(current.nationality, locale) ?? ""}
              />
            )}

            {canEditIdentity ? (
              <IdentityDocumentFields
                idPrefix="profile"
                value={identity}
                onChange={setIdentity}
                problem={identityProblem}
                optional
              />
            ) : (
              <LockedField
                label={tIdentity("document")}
                value={identityLabel(current)}
              />
            )}
          </div>

          {/* Chess Details */}
          <div className="card mb-6 p-6">
            <h2 className="font-cinzel text-text-primary border-border mb-4 border-b pb-3 text-base font-semibold tracking-wider">
              {t("chess")}
            </h2>

            {/* FIDE ID */}
            {canEditFideId ? (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="fide_id">
                    {t("fideId")}
                  </label>
                  <span className="label-optional">{t("optional")}</span>
                  <span
                    className="help-icon"
                    tabIndex={0}
                    aria-label={t("fideHelpLabel")}
                  >
                    ?
                    <div className="tooltip" role="tooltip">
                      {t("fideHelp")}
                    </div>
                  </span>
                </div>
                <input
                  id="fide_id"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  placeholder={t("example", { example: "36095765" })}
                  value={form.fide_id}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      fide_id: e.target.value.replace(/\D/g, ""),
                    }))
                  }
                  aria-describedby={
                    fideIdUnconfirmed ? "fide_id_hint" : undefined
                  }
                />
                {fideIdUnconfirmed && (
                  <p className="input-hint" id="fide_id_hint">
                    {tChess("fideIdUnconfirmedHint")}
                  </p>
                )}
              </div>
            ) : (
              <LockedField
                label={t("fideId")}
                value={current.fide_id != null ? String(current.fide_id) : ""}
              />
            )}

            {/* MCF ID */}
            {canEditMcfId ? (
              <div className="form-group">
                <div className="label-row">
                  <label className="input-label" htmlFor="national_rating_id">
                    {t("mcfId")}
                  </label>
                  <span className="label-optional">{t("optional")}</span>
                  <span
                    className="help-icon"
                    tabIndex={0}
                    aria-label={t("mcfHelpLabel")}
                  >
                    ?
                    <div className="tooltip" role="tooltip">
                      {t("mcfHelp")}
                    </div>
                  </span>
                </div>
                <input
                  id="national_rating_id"
                  className="input"
                  type="text"
                  inputMode="numeric"
                  placeholder={t("example", { example: "1234567" })}
                  value={form.national_rating_id}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      national_rating_id: e.target.value.replace(/\D/g, ""),
                    }))
                  }
                  aria-describedby={
                    mcfIdUnconfirmed ? "national_rating_id_hint" : undefined
                  }
                />
                {mcfIdUnconfirmed && (
                  <p className="input-hint" id="national_rating_id_hint">
                    {tChess("mcfIdUnconfirmedHint")}
                  </p>
                )}
              </div>
            ) : (
              <LockedField
                label={t("mcfId")}
                value={
                  current.national_rating_id != null
                    ? String(current.national_rating_id)
                    : ""
                }
              />
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              className="btn-secondary w-full"
              onClick={handleCancel}
              disabled={saving}
            >
              {t("cancel")}
            </button>
            <button
              type="submit"
              className="btn-primary w-full"
              disabled={saving}
              aria-disabled={saving}
            >
              {saving
                ? t("saving")
                : acceptUnlistedFideId || acceptUnlistedMcfId
                  ? tChess("idKeepUnlisted")
                  : t("save")}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          {/* Personal Info */}
          <SectionCard title={t("personal")}>
            <ProfileField label={t("fullName")} value={fullName} />
            <ProfileField label={t("email")} value={current.email} />
            <ProfileField
              label={t("dateOfBirth")}
              value={
                current.date_of_birth ? calendarDate(current.date_of_birth) : ""
              }
            />
            <ProfileField
              label={t("gender")}
              value={current.gender ? genderLabel(current.gender) : ""}
            />
            <ProfileField
              label={t("nationality")}
              value={countryName(current.nationality, locale) ?? ""}
            />
            <ProfileField
              label={tIdentity("document")}
              value={identityLabel(current)}
            />
          </SectionCard>

          <OkuVerificationCard
            playerId={current.player_id}
            status={current.oku_status}
            rejectionReason={current.oku_review_note}
            prizeConsent={current.oku_prize_consent}
          />

          <HelpersCard />

          {canEditIdentity && (
            <SectionCard title={tClaim("cardTitle")}>
              <p className="font-lato text-text-secondary mb-4 text-sm">
                {tClaim("cardBody")}
              </p>
              <Link
                href="/settings/claim-profile"
                className="btn-secondary inline-flex"
              >
                {tClaim("cardLink")}
              </Link>
            </SectionCard>
          )}

          {/* Chess Details */}
          <SectionCard title={t("chess")}>
            <ProfileField label={t("chessTitle")} value={current.title ?? ""} />
            <ProfileField
              label={t("fideId")}
              value={
                fideIdUnconfirmed
                  ? tChess("idUnconfirmed", { id: String(current.fide_id) })
                  : String(current.fide_id ?? "")
              }
            />
            <div className="border-border flex flex-col gap-0.5 border-b py-3">
              <span className="font-cinzel text-gold-muted text-xs font-semibold tracking-widest uppercase">
                {t("fideRating")}
              </span>
              {current.fide_rating ? (
                <div className="mt-1 flex flex-wrap gap-3">
                  {current.fide_rating.standard != null && (
                    <div className="bg-bg-raised border-border flex min-w-16 flex-col items-center rounded-md border px-4 py-2">
                      <span className="font-cinzel text-text-muted text-xs tracking-widest uppercase">
                        {t("std")}
                      </span>
                      <span className="font-lato text-text-primary text-lg font-semibold">
                        {current.fide_rating.standard}
                      </span>
                    </div>
                  )}
                  {current.fide_rating.rapid != null && (
                    <div className="bg-bg-raised border-border flex min-w-16 flex-col items-center rounded-md border px-4 py-2">
                      <span className="font-cinzel text-text-muted text-xs tracking-widest uppercase">
                        {t("rpd")}
                      </span>
                      <span className="font-lato text-text-primary text-lg font-semibold">
                        {current.fide_rating.rapid}
                      </span>
                    </div>
                  )}
                  {current.fide_rating.blitz != null && (
                    <div className="bg-bg-raised border-border flex min-w-16 flex-col items-center rounded-md border px-4 py-2">
                      <span className="font-cinzel text-text-muted text-xs tracking-widest uppercase">
                        {t("blz")}
                      </span>
                      <span className="font-lato text-text-primary text-lg font-semibold">
                        {current.fide_rating.blitz}
                      </span>
                    </div>
                  )}
                  {current.fide_rating.standard == null &&
                    current.fide_rating.rapid == null &&
                    current.fide_rating.blitz == null && (
                      <span className="font-lato text-text-body text-sm">
                        —
                      </span>
                    )}
                </div>
              ) : (
                <span className="font-lato text-text-body text-sm">—</span>
              )}
              {current.fide_rating_updated_at && (
                <span className="font-lato text-text-muted mt-1 text-xs">
                  {t("asOf", {
                    date: new Date(
                      current.fide_rating_updated_at,
                    ).toLocaleDateString(intlLocale(locale), LONG_DATE),
                  })}
                </span>
              )}
            </div>
            <ProfileField
              label={t("mcfId")}
              value={
                mcfIdUnconfirmed
                  ? tChess("idUnconfirmed", {
                      id: String(current.national_rating_id),
                    })
                  : String(current.national_rating_id ?? "")
              }
            />
            <ProfileField
              label={t("nationalRating")}
              value={
                current.national_rating != null
                  ? String(current.national_rating)
                  : ""
              }
            />
          </SectionCard>
        </div>
      )}

      <Dialog
        open={confirmFields !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmFields(null);
        }}
      >
        <DialogContent className="bg-bg-raised border-border">
          <DialogHeader>
            <DialogTitle className="font-cinzel text-text-primary">
              {t("confirmTitle")}
            </DialogTitle>
            <DialogDescription className="font-lato text-text-secondary">
              {t("confirmBody")}
            </DialogDescription>
          </DialogHeader>
          <ul className="font-lato text-text-body list-disc space-y-1 pl-5 text-sm">
            {confirmFields?.map((field) => (
              <li key={field}>{field}</li>
            ))}
          </ul>
          <DialogFooter>
            <button
              type="button"
              className="btn-secondary w-full sm:w-auto"
              onClick={() => setConfirmFields(null)}
            >
              {t("goBack")}
            </button>
            <button
              type="button"
              className="btn-primary w-full sm:w-auto"
              onClick={() => void doSave()}
            >
              {t("confirmSave")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
