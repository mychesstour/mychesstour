"use client";

import { useTranslations } from "next-intl";
import type { PasswordRequirements as Requirements } from "@/services/auth/auth-validation";

const ORDER: (keyof Requirements)[] = [
  "minLength",
  "hasUppercase",
  "hasNumber",
  "hasLowercase",
  "hasSymbol",
];

export function PasswordStrength({ met }: { met: number }) {
  const t = useTranslations("Password");
  return (
    <div
      className="strength-bar"
      role="meter"
      aria-label={t("strength")}
      aria-valuenow={met}
      aria-valuemin={0}
      aria-valuemax={5}
      aria-valuetext={t("strengthValue", { met })}
    >
      <div className="strength-fill" style={{ width: `${(met / 5) * 100}%` }} />
    </div>
  );
}

export default function PasswordRequirements({
  id,
  requirements,
  error = false,
}: {
  id: string;
  requirements: Requirements;
  error?: boolean;
}) {
  const t = useTranslations("Password");
  return (
    <div
      id={id}
      className={`pw-requirements ${error ? "pw-requirements--error" : ""}`}
    >
      <p className="pw-req-title">{t("title")}</p>
      <ul className="pw-req-grid">
        {ORDER.map((key) => (
          <li
            key={key}
            className={`pw-req ${requirements[key] ? "pw-req--met" : ""}`}
          >
            <div className="pw-req-dot" aria-hidden="true" />
            {t(key)}
            <span className="sr-only">
              {" "}
              {requirements[key] ? t("met") : t("notMet")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
