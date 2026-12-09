"use client";

import { useLocale } from "next-intl";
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
          Privacy Policy
        </Link>
      </label>
    </div>
  );
}

export async function recordSensitiveDataConsent(
  category: SensitiveDataCategory,
  endpoint = "/api/v1/profile/consents",
): Promise<string | null> {
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category }),
    });
    if (res.ok) return null;
    const json = await res.json().catch(() => null);
    return (
      json?.error?.message ??
      "We couldn't record your consent. Please try again."
    );
  } catch {
    return "A network error occurred. Please try again.";
  }
}
