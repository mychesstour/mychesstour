"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { calculateAge } from "@/app/[locale]/tournaments/utils";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import { MCF_ID_UNLISTED } from "@/lib/reference/mcf";
import type { PlayerProfile } from "../types";

/** Self-serviceable profile fields the registration prompt can collect inline. */
export type CompletableField =
  | "date_of_birth"
  | "gender"
  | "fide_id"
  | "national_rating_id"
  | "nationality";

const inputClass =
  "border-border bg-bg-raised font-lato text-text-primary focus:border-gold-bright w-full rounded-md border px-3 py-2.5 text-sm transition-colors focus:outline-none";

interface Props {
  missing: CompletableField[];
  /** Receives the saved values so the parent can merge them into its profile. */
  onSaved: (updated: Partial<PlayerProfile>) => void;
  saveUrl?: string;
  playerName?: string | null;
}

export default function CompleteProfilePrompt({
  missing,
  onSaved,
  saveUrl = "/api/v1/profile",
  playerName = null,
}: Props) {
  const t = useTranslations("Register.profile");
  const tChess = useTranslations("Chess");
  const tRegister = useTranslations("Register");
  const [gender, setGender] = useState("");
  const [dob, setDob] = useState("");
  const [fideId, setFideId] = useState("");
  const [mcfId, setMcfId] = useState("");
  const [unlistedMcfId, setUnlistedMcfId] = useState<string | null>(null);
  const [nationality, setNationality] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needs = (f: CompletableField) => missing.includes(f);
  const acceptUnlisted =
    needs("national_rating_id") && mcfId !== "" && mcfId === unlistedMcfId;
  const hasIdField = needs("fide_id") || needs("national_rating_id");

  function validate(): string | null {
    if (needs("gender") && gender !== "male" && gender !== "female") {
      return playerName
        ? t("genderRequiredFor", { name: playerName })
        : t("genderRequired");
    }
    if (needs("nationality") && !nationality) {
      return playerName
        ? t("nationalityRequiredFor", { name: playerName })
        : t("nationalityRequired");
    }
    if (needs("date_of_birth")) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
        return t("dobInvalid");
      }
      const d = new Date(dob);
      const now = new Date();
      if (Number.isNaN(d.getTime()) || d > now) {
        return t("dobFuture");
      }
      if (calculateAge(d, now) > 120) {
        return t("dobInvalid");
      }
    }
    if (needs("fide_id") && !/^\d+$/.test(fideId)) {
      return t("fideDigits");
    }
    if (needs("national_rating_id") && !/^\d+$/.test(mcfId)) {
      return t("mcfDigits");
    }
    return null;
  }

  async function handleSave() {
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setSaving(true);
    setError(null);

    // Send only the fields being completed; the PATCH endpoint enforces set-once,
    // so these null→value writes are accepted exactly once.
    const payload: Record<string, unknown> = {};
    const updated: Partial<PlayerProfile> = {};
    if (needs("gender")) {
      payload.gender = gender;
      updated.gender = gender as "male" | "female";
    }
    if (needs("date_of_birth")) {
      payload.date_of_birth = dob;
      updated.date_of_birth = dob;
    }
    if (needs("nationality")) {
      payload.nationality = nationality;
      updated.nationality = nationality;
    }
    if (needs("fide_id")) {
      const n = parseInt(fideId, 10);
      payload.fide_id = n;
      updated.fide_id = n;
    }
    if (needs("national_rating_id")) {
      const n = parseInt(mcfId, 10);
      payload.national_rating_id = n;
      if (acceptUnlisted) payload.accept_unlisted_national_rating_id = true;
      updated.national_rating_id = n;
      updated.national_rating_verified = !acceptUnlisted;
    }

    try {
      const res = await fetch(saveUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        if (json.error?.code === MCF_ID_UNLISTED) setUnlistedMcfId(mcfId);
        setError(json.error?.message ?? t("saveFailed"));
        return;
      }
      onSaved(updated);
    } catch {
      setError(tRegister("networkError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card card--featured flex flex-col gap-3 p-6">
      <h2 className="font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase">
        {playerName ? t("headingFor", { name: playerName }) : t("heading")}
      </h2>

      {needs("gender") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("gender")}
          </span>
          <select
            value={gender}
            onChange={(e) => setGender(e.target.value)}
            className={`${inputClass} cursor-pointer appearance-none`}
          >
            <option value="">{t("select")}</option>
            <option value="male">{tChess("gender.male")}</option>
            <option value="female">{tChess("gender.female")}</option>
          </select>
        </label>
      )}

      {needs("date_of_birth") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("dateOfBirth")}
          </span>
          <input
            type="date"
            value={dob}
            onChange={(e) => setDob(e.target.value)}
            className={inputClass}
          />
        </label>
      )}

      {needs("nationality") && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor="complete-profile-nationality"
            className="font-lato text-text-secondary text-sm"
          >
            {t("nationality")}
          </label>
          <CountryDropdown
            id="complete-profile-nationality"
            placeholder={
              playerName
                ? t("selectNationalityFor", { name: playerName })
                : t("selectNationality")
            }
            onChange={(c) => setNationality(c.alpha2)}
          />
        </div>
      )}

      {needs("fide_id") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("fideId")}
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={fideId}
            onChange={(e) =>
              setFideId(e.target.value.replace(/\D/g, "").slice(0, 10))
            }
            placeholder={t("example", { example: "5834567" })}
            aria-describedby="complete-profile-id-note"
            className={inputClass}
          />
        </label>
      )}

      {needs("national_rating_id") && (
        <label className="flex flex-col gap-1">
          <span className="font-lato text-text-secondary text-sm">
            {t("mcfId")}
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={mcfId}
            onChange={(e) =>
              setMcfId(e.target.value.replace(/\D/g, "").slice(0, 10))
            }
            placeholder={t("example", { example: "12345" })}
            aria-describedby="complete-profile-id-note"
            className={inputClass}
          />
        </label>
      )}

      {hasIdField && (
        <p
          id="complete-profile-id-note"
          className="font-lato text-text-muted text-xs"
        >
          {t("idsOnce")}
        </p>
      )}

      {error && (
        <p className="font-lato text-sm text-red-400" role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="btn-primary w-full rounded-md"
      >
        {saving
          ? t("saving")
          : acceptUnlisted
            ? tChess("mcfIdKeepUnlisted")
            : t("save")}
      </button>
    </div>
  );
}
