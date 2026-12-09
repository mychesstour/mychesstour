"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import {
  currentConsent,
  onBehalfConsent,
  type ConsentBasis,
  type SensitiveDataCategory,
} from "@/lib/reference/legal";

interface Props {
  category: SensitiveDataCategory;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  basis?: ConsentBasis;
  id?: string;
}

export default function SensitiveDataConsent({
  category,
  checked,
  onChange,
  disabled,
  basis,
  id = `sensitive-data-consent-${category}`,
}: Props) {
  const locale = useLocale();
  const t = useTranslations("SensitiveDataConsent");
  const wording = basis
    ? onBehalfConsent(category, basis)
    : currentConsent(category);
  return (
    <div className="check-row">
      <input
        id={id}
        type="checkbox"
        className="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label className="check-label mb-0" htmlFor={id}>
        {wording.statement[locale]}{" "}
        <Link href="/privacy" target="_blank" rel="noopener noreferrer">
          {t("privacyPolicy")}
        </Link>
      </label>
    </div>
  );
}

export function useRecordSensitiveDataConsent(): (
  category: SensitiveDataCategory,
  endpoint?: string,
) => Promise<string | null> {
  const t = useTranslations("SensitiveDataConsent");
  return async (category, endpoint = "/api/v1/profile/consents") => {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category }),
      });
      if (res.ok) return null;
      const json = await res.json().catch(() => null);
      return json?.error?.message ?? t("recordFailed");
    } catch {
      return t("networkError");
    }
  };
}
