"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type messages from "@/i18n/messages/en.json";
import {
  SUPPORTED_COUNTRIES,
  regionsForCountry,
  timeZoneForRegion,
} from "@/lib/tournaments/venues";
import type { BasicInfoData } from "../../types";
import { useTournamentWizard } from "../TournamentWizardContext";
import { errorAttributes } from "@/lib/forms/first-error";
import { timeZoneAbbreviation } from "@/lib/tournaments/datetime";

type NameStatus = "idle" | "checking" | "available" | "taken" | "error";

type ErrorKey = keyof (typeof messages)["Wizard"]["basic"]["errors"];

type FieldErrors = {
  name?: ErrorKey;
  venueName?: ErrorKey;
  venueCity?: ErrorKey;
  venueState?: ErrorKey;
};

const NO_ERRORS: FieldErrors = {};

async function checkNameAvailability(
  name: string,
  excludeId?: string | null,
): Promise<NameStatus> {
  try {
    const url = new URL(
      "/api/v1/tournaments/name-check",
      window.location.origin,
    );
    url.searchParams.set("name", name);
    if (excludeId) url.searchParams.set("excludeId", excludeId);
    const res = await fetch(url.toString());
    if (!res.ok) return "error";
    const json = await res.json();
    return json.available ? "available" : "taken";
  } catch {
    return "error";
  }
}

function validate(data: BasicInfoData, nameStatus: NameStatus): FieldErrors {
  const errors: FieldErrors = {};

  if (!data.name.trim()) {
    errors.name = "nameRequired";
  } else if (nameStatus === "taken") {
    errors.name = "nameTaken";
  } else if (nameStatus === "error") {
    errors.name = "nameError";
  }

  if (!data.venueName.trim()) {
    errors.venueName = "venueNameRequired";
  }
  if (!data.venueCity.trim()) {
    errors.venueCity = "venueCityRequired";
  }
  if (!data.venueState) {
    errors.venueState = "stateRequired";
  }

  return errors;
}

export default function BasicInfoStep() {
  const t = useTranslations("Wizard.basic");
  const tWizard = useTranslations("Wizard");
  const {
    setBasicInfoData,
    basicInfoData,
    goNext,
    registerStepHandler,
    excludeId,
    isLocked,
  } = useTournamentWizard();
  const nameLocked = isLocked("name");

  // WizardShell only mounts steps after the context has hydrated, so the
  // context value is already the restored one here.
  const [form, setForm] = useState<BasicInfoData>(basicInfoData);
  const [nameStatus, setNameStatus] = useState<NameStatus>("idle");
  const [showErrors, setShowErrors] = useState(false);
  const nameCheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Errors are derived from the form — no need to mirror them into state.
  const errors = showErrors ? validate(form, nameStatus) : NO_ERRORS;

  const handleNameChange = (value: string) => {
    setForm((f) => ({ ...f, name: value }));
    setNameStatus("idle");

    if (nameCheckTimer.current) clearTimeout(nameCheckTimer.current);

    if (!value.trim()) return;

    nameCheckTimer.current = setTimeout(async () => {
      setNameStatus("checking");
      const status = await checkNameAvailability(value.trim(), excludeId);
      setNameStatus(status);
    }, 600);
  };

  const attemptNext = useCallback(async () => {
    setShowErrors(true);

    let currentNameStatus = nameStatus;

    // A locked name can't change, so it can't have become a duplicate.
    if (nameLocked) {
      currentNameStatus = "available";
    } else if (
      form.name.trim() &&
      (nameStatus === "idle" || nameStatus === "checking")
    ) {
      setNameStatus("checking");
      currentNameStatus = await checkNameAvailability(
        form.name.trim(),
        excludeId,
      );
      setNameStatus(currentNameStatus);
    }

    const fieldErrors = validate(form, currentNameStatus);
    if (Object.keys(fieldErrors).length > 0) return;

    setBasicInfoData(form);
    goNext();
  }, [form, nameStatus, nameLocked, excludeId, setBasicInfoData, goNext]);

  useEffect(() => {
    registerStepHandler(0, attemptNext);
  }, [registerStepHandler, attemptNext]);

  const field = (key: keyof BasicInfoData, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  const regions = regionsForCountry(form.venueCountry);

  // Derived, never picked. Shown so the organizer can see which clock the dates
  // they are about to enter will be read in.
  const timeZone = timeZoneForRegion(form.venueCountry, form.venueState);

  // Changing country invalidates the selected state — the two lists don't
  // overlap, so keeping the old value would submit a region the new country
  // doesn't have and fail server-side validation.
  const handleCountryChange = (code: string) => {
    setForm((f) => ({ ...f, venueCountry: code, venueState: "" }));
  };

  return (
    <div>
      <h2 className="font-cinzel text-text-primary mb-1 text-lg font-bold tracking-wide">
        {t("heading")}
      </h2>
      <p className="font-lato text-text-muted mb-6 text-sm">{t("intro")}</p>

      {/* Tournament Name */}
      <div className="form-group">
        <div className="label-row">
          <label htmlFor="tournament-name" className="input-label">
            {t("name")}
          </label>
          <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
            *
          </span>
        </div>
        <div className="relative">
          <input
            id="tournament-name"
            type="text"
            className={`input pr-8 ${showErrors && errors.name ? "input-error" : ""}`}
            {...errorAttributes("tournament-name-error", errors.name)}
            placeholder={t("namePlaceholder")}
            value={form.name}
            onChange={(e) => handleNameChange(e.target.value)}
            disabled={nameLocked}
            maxLength={255}
            autoComplete="off"
          />
          {nameStatus === "checking" && (
            <span className="text-text-muted absolute top-1/2 right-3 -translate-y-1/2 text-xs">
              …
            </span>
          )}
          {nameStatus === "available" && form.name.trim() && (
            <span className="text-success absolute top-1/2 right-3 -translate-y-1/2 text-sm">
              ✓
            </span>
          )}
        </div>
        {showErrors && errors.name && (
          <p id="tournament-name-error" className="input-hint error">
            {t(`errors.${errors.name}`)}
          </p>
        )}
        {nameStatus === "available" && form.name.trim() && !errors.name && (
          <p className="input-hint" style={{ color: "var(--color-success)" }}>
            {t("nameAvailable")}
          </p>
        )}
      </div>

      {/* Description */}
      <div className="form-group">
        <div className="label-row">
          <label htmlFor="tournament-description" className="input-label">
            {t("description")}
          </label>
          <span className="label-optional">{tWizard("optional")}</span>
        </div>
        <textarea
          id="tournament-description"
          className="input min-h-24 resize-y"
          placeholder={t("descriptionPlaceholder")}
          value={form.description}
          onChange={(e) => field("description", e.target.value)}
          disabled={isLocked("description")}
          rows={3}
        />
      </div>

      {/* Venue Name + City row */}
      <div className="input-row">
        <div className="form-group">
          <div className="label-row">
            <label htmlFor="venue-name" className="input-label">
              {t("venueName")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <input
            id="venue-name"
            type="text"
            className={`input ${showErrors && errors.venueName ? "input-error" : ""}`}
            {...errorAttributes("venue-name-error", errors.venueName)}
            placeholder={t("venueNamePlaceholder")}
            value={form.venueName}
            onChange={(e) => field("venueName", e.target.value)}
            disabled={isLocked("venue_name")}
            maxLength={255}
          />
          {showErrors && errors.venueName && (
            <p id="venue-name-error" className="input-hint error">
              {t(`errors.${errors.venueName}`)}
            </p>
          )}
        </div>

        <div className="form-group">
          <div className="label-row">
            <label htmlFor="venue-city" className="input-label">
              {t("venueCity")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <input
            id="venue-city"
            type="text"
            maxLength={100}
            className={`input ${showErrors && errors.venueCity ? "input-error" : ""}`}
            {...errorAttributes("venue-city-error", errors.venueCity)}
            placeholder={t("venueCityPlaceholder")}
            value={form.venueCity}
            onChange={(e) => field("venueCity", e.target.value)}
            disabled={isLocked("venue_city")}
          />
          {showErrors && errors.venueCity && (
            <p id="venue-city-error" className="input-hint error">
              {t(`errors.${errors.venueCity}`)}
            </p>
          )}
        </div>
      </div>

      {/* State + Country row */}
      <div className="input-row">
        <div className="form-group">
          <div className="label-row">
            <label htmlFor="venue-state" className="input-label">
              {t("state")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <select
            id="venue-state"
            className={`input ${showErrors && errors.venueState ? "input-error" : ""}`}
            {...errorAttributes("venue-state-error", errors.venueState)}
            value={form.venueState}
            onChange={(e) => field("venueState", e.target.value)}
            disabled={isLocked("venue_state")}
          >
            <option value="">{t("selectState")}</option>
            {regions.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
          {showErrors && errors.venueState ? (
            <p id="venue-state-error" className="input-hint error">
              {t(`errors.${errors.venueState}`)}
            </p>
          ) : (
            form.venueState && (
              <p className="input-hint">
                {t("times", {
                  abbreviation: timeZoneAbbreviation(timeZone),
                  zone: timeZone,
                })}
              </p>
            )
          )}
        </div>

        <div className="form-group">
          <div className="label-row">
            <label htmlFor="venue-country" className="input-label">
              {t("country")}
            </label>
            <span aria-hidden="true" className="text-danger ml-0.5 text-sm">
              *
            </span>
          </div>
          <select
            id="venue-country"
            className="input"
            value={form.venueCountry}
            onChange={(e) => handleCountryChange(e.target.value)}
            disabled={isLocked("venue_country")}
          >
            {SUPPORTED_COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          <p className="input-hint">{t("countryHint")}</p>
        </div>
      </div>
    </div>
  );
}
