"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { useModalFocus } from "@/lib/a11y/use-modal-focus";
import { TERMS_VERSION, formatLegalVersion } from "@/lib/reference/legal";
import LegalContent from "./LegalContent";

interface Props {
  document: "terms" | "privacy";
  onClose: () => void;
}

export default function LegalModal({
  document: legalDocument,
  onClose,
}: Props) {
  const t = useTranslations("Legal");
  const locale = useLocale();
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const titleId = `${legalDocument}-modal-title`;

  return (
    <div
      ref={dialogRef}
      className="modal-overlay outline-none"
      role="dialog"
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal--featured">
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">
            {t(`${legalDocument}.title`)}
          </h2>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label={t(`${legalDocument}.closeLabel`)}
          >
            ✕
          </button>
        </div>

        <div
          className="modal-body"
          role="region"
          aria-label={t(`${legalDocument}.textLabel`)}
          tabIndex={0}
        >
          <p className="modal-paragraph">
            <strong>
              {t("effectiveDate", {
                date: formatLegalVersion(TERMS_VERSION, locale),
              })}
            </strong>
          </p>
          <LegalContent
            document={legalDocument}
            locale={locale}
            variant="modal"
          />
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t("close")}
          </button>
        </div>
      </div>
    </div>
  );
}
