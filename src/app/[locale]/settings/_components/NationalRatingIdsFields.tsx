"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CountryDropdown } from "@/components/ui/country-dropdown";
import { errorAttributes } from "@/lib/forms/first-error";
import {
  changeKey,
  draftsOf,
  readNationalRatingIds,
  type NationalRatingIdDraft,
} from "@/lib/national-ratings/drafts";
import type { NationalRatingId } from "@/lib/national-ratings/ids";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { countryName } from "@/lib/reference/countries";
import { importsRatingList } from "@/lib/reference/national-ratings";

const PROBLEM_TEXT = {
  country: "countryRequired",
  duplicate: "countryTaken",
  national_rating_id: "digits",
} as const;

export function useNationalRatingIds(saved: NationalRatingId[]) {
  const [drafts, setDrafts] = useState(() => draftsOf(saved));
  const [unlisted, setUnlisted] = useState<string[]>([]);
  const { changes, problem } = readNationalRatingIds(saved, drafts, unlisted);
  return {
    saved,
    drafts,
    setDrafts,
    changes,
    problem,
    acceptsUnlisted: changes.some(({ accept_unlisted }) => accept_unlisted),
    markUnlisted: (country: string | undefined) =>
      setUnlisted((prev) => [
        ...prev,
        ...changes.filter((each) => each.country === country).map(changeKey),
      ]),
    reset: (next: NationalRatingId[]) => {
      setDrafts(draftsOf(next));
      setUnlisted([]);
    },
  };
}

type NationalRatingIdsState = ReturnType<typeof useNationalRatingIds>;

interface Props {
  idPrefix: string;
  state: NationalRatingIdsState;
  showProblem: boolean;
}

export default function NationalRatingIdsFields({
  idPrefix,
  state: { saved, drafts, setDrafts, problem },
  showProblem,
}: Props) {
  const t = useTranslations("NationalRatingIds");
  const tChess = useTranslations("Chess");
  const locale = useLocale();
  const change = (key: number, changes: Partial<NationalRatingIdDraft>) =>
    setDrafts((prev) =>
      prev.map((draft) =>
        draft.key === key ? { ...draft, ...changes } : draft,
      ),
    );

  function add() {
    setDrafts((prev) => [
      ...prev,
      {
        key: Math.max(-1, ...prev.map(({ key }) => key)) + 1,
        country: "",
        national_rating_id: "",
        added: true,
      },
    ]);
  }

  return (
    <fieldset className="form-group">
      <legend className="input-label">{t("title")}</legend>
      <p className="input-hint mb-3">{t("help")}</p>

      {saved
        .filter(({ verified }) => verified)
        .map(({ country, national_rating_id }) => (
          <div
            key={country}
            className="bg-bg-sunken border-border mb-4 rounded-md border px-4 py-3"
          >
            <p className="font-cinzel text-gold-dim mb-1 text-xs font-semibold tracking-widest uppercase">
              {t("idOf", { country: countryName(country, locale) })}
            </p>
            <p className="font-lato text-text-secondary text-sm">
              {national_rating_id}
            </p>
            <p className="font-lato text-text-muted mt-1 text-xs">
              {t("contactToChange", { email: SUPPORT_EMAIL })}
            </p>
          </div>
        ))}

      {drafts.map((draft) => {
        const id = `${idPrefix}-national-${draft.key}`;
        const found =
          showProblem && problem?.key === draft.key ? problem.field : null;
        const name = draft.country
          ? t("idOf", { country: countryName(draft.country, locale) })
          : t("id");
        return (
          <div key={draft.key} className="mb-4">
            {draft.added && (
              <div className="mb-3">
                <label
                  className="input-label mb-1.5 block"
                  htmlFor={`${id}-country`}
                >
                  {t("country")}
                </label>
                <CountryDropdown
                  id={`${id}-country`}
                  placeholder={t("selectCountry")}
                  onChange={({ alpha2 }) =>
                    change(draft.key, { country: alpha2 })
                  }
                  {...errorAttributes(
                    `${id}-error`,
                    found === "country" || found === "duplicate",
                  )}
                />
              </div>
            )}
            <label className="input-label mb-1.5 block" htmlFor={id}>
              {name}
            </label>
            <input
              id={id}
              className={`input ${found === "national_rating_id" ? "input-error" : ""}`}
              type="text"
              inputMode="numeric"
              value={draft.national_rating_id}
              onChange={(e) =>
                change(draft.key, {
                  national_rating_id: e.target.value
                    .replace(/\D/g, "")
                    .slice(0, 10),
                })
              }
              {...errorAttributes(
                `${id}-error`,
                found === "national_rating_id",
                draft.added ? undefined : `${id}-hint`,
              )}
            />
            {found && (
              <p id={`${id}-error`} className="input-hint error" role="alert">
                {t(PROBLEM_TEXT[found])}
              </p>
            )}
            {!draft.added && (
              <p id={`${id}-hint`} className="input-hint">
                {tChess(
                  importsRatingList(draft.country)
                    ? "nationalRatingIdUnconfirmedHint"
                    : "nationalRatingIdUncheckedHint",
                )}
              </p>
            )}
            {draft.added && (
              <button
                type="button"
                className="font-lato text-text-muted hover:text-danger mt-1 text-sm underline"
                onClick={() =>
                  setDrafts((prev) =>
                    prev.filter(({ key }) => key !== draft.key),
                  )
                }
              >
                {t("remove")}
              </button>
            )}
          </div>
        );
      })}

      <button type="button" className="btn-secondary px-4 py-2" onClick={add}>
        {t("add")}
      </button>
    </fieldset>
  );
}
