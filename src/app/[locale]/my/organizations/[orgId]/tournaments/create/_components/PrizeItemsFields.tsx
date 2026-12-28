"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type messages from "@/i18n/messages/en.json";
import { errorAttributes } from "@/lib/forms/first-error";
import { PRIZE_ITEMS, type PrizeItem } from "@/lib/tournaments/prizes";

type ErrorKey = keyof (typeof messages)["Wizard"]["prizes"]["errors"];

export default function PrizeItemsFields({
  items = [],
  description,
  keptItems = [],
  error,
  onChange,
}: {
  items?: PrizeItem[];
  description?: string | null;
  keptItems?: PrizeItem[];
  error?: ErrorKey;
  onChange: (changes: {
    items?: PrizeItem[];
    description?: string | null;
  }) => void;
}) {
  const t = useTranslations("Wizard.prizes");
  const uid = useId();

  return (
    <div className="mt-2">
      <div className="font-lato text-text-muted flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {PRIZE_ITEMS.map((item) => (
          <label key={item} className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={items.includes(item)}
              disabled={keptItems.includes(item)}
              onChange={(e) =>
                onChange({
                  items: e.target.checked
                    ? [...items, item]
                    : items.filter((i) => i !== item),
                })
              }
            />
            {t(`items.${item}`)}
          </label>
        ))}
      </div>
      {(items.includes("other") || Boolean(description)) && (
        <div className="mt-2">
          <label htmlFor={`${uid}-description`} className="sr-only">
            {t("description")}
          </label>
          <input
            id={`${uid}-description`}
            type="text"
            className={`input w-full ${error ? "input-error" : ""}`}
            {...errorAttributes(`${uid}-description-error`, error)}
            placeholder={t("description")}
            maxLength={255}
            value={description ?? ""}
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </div>
      )}
      {error && (
        <p id={`${uid}-description-error`} className="input-hint error mt-0.5">
          {t(`errors.${error}`)}
        </p>
      )}
    </div>
  );
}
