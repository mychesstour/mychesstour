"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { FORM_ERROR, useShowFirstError } from "@/lib/forms/first-error";
import { FIDE_ID_UNLISTED } from "@/lib/reference/fide";
import { NATIONAL_RATING_ID_UNLISTED } from "@/lib/reference/national-ratings";
import {
  acceptsUnlisted,
  type DetailsDraft,
  type DetailsProblems,
  EMPTY_DRAFT,
  fieldsToSave,
  findProblems,
  type MissingDetails,
  toProfileUpdate,
} from "../_lib/details";
import type { PlayerProfile } from "../types";
import DetailsFields from "./DetailsFields";

export interface DetailsSection extends MissingDetails {
  id: string;
  heading: string | null;
  playerName: string | null;
  saveUrl: string;
}

export type SavedDetails = Record<string, Partial<PlayerProfile>>;

interface Props {
  sections: DetailsSection[];
  onSaved: (saved: SavedDetails, everyone: boolean) => void;
  onOptionalTyped?: (sectionId: string, typed: boolean) => void;
}

const UNLISTED_FIELD = {
  [FIDE_ID_UNLISTED]: "fide_id",
  [NATIONAL_RATING_ID_UNLISTED]: "national_rating_id",
} as const;

export default function DetailsForm({
  sections,
  onSaved,
  onOptionalTyped,
}: Props) {
  const t = useTranslations("Register.profile");
  const tChess = useTranslations("Chess");
  const tRegister = useTranslations("Register");
  const id = useId();
  const [drafts, setDrafts] = useState<Record<string, DetailsDraft>>({});
  const [problems, setProblems] = useState<Record<string, DetailsProblems>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [cardRef, showFirstError] = useShowFirstError<HTMLDivElement>();

  if (sections.length === 0) return null;

  const draftOf = (section: DetailsSection) =>
    drafts[section.id] ?? EMPTY_DRAFT;
  const change = (sectionId: string, changes: Partial<DetailsDraft>) =>
    setDrafts((prev) => ({
      ...prev,
      [sectionId]: { ...(prev[sectionId] ?? EMPTY_DRAFT), ...changes },
    }));

  function edit(section: DetailsSection, changes: Partial<DetailsDraft>) {
    change(section.id, changes);
    const draft = { ...draftOf(section), ...changes };
    onOptionalTyped?.(
      section.id,
      section.optional.some((field) => draft[field] !== ""),
    );
  }

  async function save(
    section: DetailsSection,
  ): Promise<{ updated: Partial<PlayerProfile> } | { error: string }> {
    const draft = draftOf(section);
    const { payload, updated } = toProfileUpdate(section, draft);
    try {
      const res = await fetch(section.saveUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (res.ok) return { updated };
      const code = json.error?.code as keyof typeof UNLISTED_FIELD;
      const field = UNLISTED_FIELD[code];
      if (field) {
        change(section.id, {
          unlisted: { ...draft.unlisted, [field]: draft[field] },
        });
      }
      return { error: json.error?.message ?? t("saveFailed") };
    } catch {
      return { error: tRegister("networkError") };
    }
  }

  const toSave = sections.filter(
    (section) => fieldsToSave(section, draftOf(section)).length > 0,
  );

  async function handleSave() {
    const found = Object.fromEntries(
      sections.map((section) => [
        section.id,
        findProblems(section, draftOf(section)),
      ]),
    );
    setProblems(found);
    setErrors({});
    if (Object.values(found).some((each) => Object.keys(each).length > 0)) {
      showFirstError();
      return;
    }

    setSaving(true);
    const saved: SavedDetails = {};
    const refused: Record<string, string> = {};
    for (const section of toSave) {
      const result = await save(section);
      if ("updated" in result) saved[section.id] = result.updated;
      else refused[section.id] = result.error;
    }
    setSaving(false);
    setErrors(refused);
    const everyone = Object.keys(refused).length === 0;
    if (Object.keys(saved).length > 0) onSaved(saved, everyone);
    if (!everyone) showFirstError();
  }

  const onlyOptional = sections.every(({ missing }) => missing.length === 0);
  const only = sections.length === 1 ? sections[0] : null;
  const nameInHeading = only && !only.heading ? only.playerName : null;
  const hasIdField = sections.some(
    ({ missing, optional }) =>
      optional.length > 0 ||
      missing.includes("fide_id") ||
      missing.includes("national_rating_id"),
  );
  const noteId = `${id}-id-note`;
  const confirmsNumber = sections.some(
    (section) =>
      acceptsUnlisted(section, draftOf(section), "fide_id") ||
      acceptsUnlisted(section, draftOf(section), "national_rating_id"),
  );

  return (
    <div ref={cardRef} className="card card--featured flex flex-col gap-3 p-6">
      <h2 className="font-cinzel text-text-muted text-xs font-semibold tracking-widest uppercase">
        {onlyOptional
          ? t("headingOptional")
          : nameInHeading
            ? t("headingFor", { name: nameInHeading })
            : t("heading")}
      </h2>

      {sections.map((section) => {
        const headingId = `${id}-${section.id}-heading`;
        return (
          <div
            key={section.id}
            role={section.heading ? "group" : undefined}
            aria-labelledby={section.heading ? headingId : undefined}
            className="border-border flex flex-col gap-3 not-first-of-type:mt-2 not-first-of-type:border-t not-first-of-type:pt-4"
          >
            {section.heading && (
              <h3
                id={headingId}
                className="font-cinzel text-text-primary text-sm font-semibold tracking-wider"
              >
                {section.heading}
              </h3>
            )}
            <DetailsFields
              idPrefix={`${id}-${section.id}`}
              missing={section.missing}
              optional={section.optional}
              ratingCountry={section.ratingCountry}
              playerName={section.playerName}
              draft={draftOf(section)}
              problems={problems[section.id] ?? {}}
              noteId={noteId}
              onChange={(changes) => edit(section, changes)}
            />
            {errors[section.id] && (
              <p
                {...FORM_ERROR}
                className="font-lato text-sm text-red-400"
                role="alert"
              >
                {errors[section.id]}
              </p>
            )}
          </div>
        );
      })}

      {hasIdField && (
        <p id={noteId} className="font-lato text-text-muted text-xs">
          {t("idsNote")}
        </p>
      )}

      <button
        type="button"
        onClick={handleSave}
        disabled={saving || toSave.length === 0}
        className={`${onlyOptional ? "btn-secondary" : "btn-primary"} w-full rounded-md`}
      >
        {saving
          ? t("saving")
          : confirmsNumber
            ? tChess("idKeepUnlisted")
            : onlyOptional
              ? t("saveOptional")
              : t("save")}
      </button>
    </div>
  );
}
