import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import OrganizerAgreementEn from "./OrganizerAgreementEn";
import OrganizerAgreementMs from "./OrganizerAgreementMs";
import PrivacyEn from "./PrivacyEn";
import PrivacyMs from "./PrivacyMs";
import TermsEn from "./TermsEn";
import TermsMs from "./TermsMs";
import type { LegalContentProps, LegalVariant } from "./shared";

export type LegalDocument = "terms" | "privacy" | "organizerAgreement";

const CONTENT: Readonly<
  Record<
    LegalDocument,
    Readonly<Record<Locale, ComponentType<LegalContentProps>>>
  >
> = {
  terms: { en: TermsEn, ms: TermsMs },
  privacy: { en: PrivacyEn, ms: PrivacyMs },
  organizerAgreement: { en: OrganizerAgreementEn, ms: OrganizerAgreementMs },
};

interface Props {
  document: LegalDocument;
  locale: Locale;
  variant: LegalVariant;
}

export default function LegalContent({ document, locale, variant }: Props) {
  const Content = CONTENT[document][locale];
  return (
    <div className="legal-text">
      <Content variant={variant} />
    </div>
  );
}
