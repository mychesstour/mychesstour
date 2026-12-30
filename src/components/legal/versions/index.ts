import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import type { LegalDocument } from "@/lib/reference/legal";
import type { LegalContentProps } from "../shared";
import OrganizerAgreementEn20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementEn";
import OrganizerAgreementMs20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementMs";
import PrivacyEn20261230 from "./privacy/2026-12-30/PrivacyEn";
import PrivacyMs20261230 from "./privacy/2026-12-30/PrivacyMs";
import TermsEn20261230 from "./terms/2026-12-30/TermsEn";
import TermsMs20261230 from "./terms/2026-12-30/TermsMs";

type LegalBody = Readonly<Record<Locale, ComponentType<LegalContentProps>>>;

export const LEGAL_VERSIONS: Readonly<
  Record<LegalDocument, Readonly<Record<string, LegalBody>>>
> = {
  terms: {
    "2026-12-30": { en: TermsEn20261230, ms: TermsMs20261230 },
  },
  privacy: {
    "2026-12-30": { en: PrivacyEn20261230, ms: PrivacyMs20261230 },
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
