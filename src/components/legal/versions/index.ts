import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import type { LegalDocument } from "@/lib/reference/legal";
import type { LegalContentProps } from "../shared";
import OrganizerAgreementEn20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementEn";
import OrganizerAgreementMs20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementMs";
import PrivacyEn20261228 from "./privacy/2026-12-28/PrivacyEn";
import PrivacyMs20261228 from "./privacy/2026-12-28/PrivacyMs";
import TermsEn20261228 from "./terms/2026-12-28/TermsEn";
import TermsMs20261228 from "./terms/2026-12-28/TermsMs";

type LegalBody = Readonly<Record<Locale, ComponentType<LegalContentProps>>>;

export const LEGAL_VERSIONS: Readonly<
  Record<LegalDocument, Readonly<Record<string, LegalBody>>>
> = {
  terms: {
    "2026-12-28": { en: TermsEn20261228, ms: TermsMs20261228 },
  },
  privacy: {
    "2026-12-28": { en: PrivacyEn20261228, ms: PrivacyMs20261228 },
  },
  organizerAgreement: {
    "2026-12-27": {
      en: OrganizerAgreementEn20261227,
      ms: OrganizerAgreementMs20261227,
    },
  },
};

export function legalBody(
  document: LegalDocument,
  version: string,
): LegalBody | null {
  return Object.hasOwn(LEGAL_VERSIONS[document], version)
    ? LEGAL_VERSIONS[document][version]
    : null;
}
