import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import type { LegalDocument } from "@/lib/reference/legal";
import type { LegalContentProps } from "../shared";
import OrganizerAgreementEn20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementEn";
import OrganizerAgreementMs20261227 from "./organizer-agreement/2026-12-27/OrganizerAgreementMs";
import PrivacyEn20261227 from "./privacy/2026-12-27/PrivacyEn";
import PrivacyMs20261227 from "./privacy/2026-12-27/PrivacyMs";
import TermsEn20261227 from "./terms/2026-12-27/TermsEn";
import TermsMs20261227 from "./terms/2026-12-27/TermsMs";

type LegalBody = Readonly<Record<Locale, ComponentType<LegalContentProps>>>;

export const LEGAL_VERSIONS: Readonly<
  Record<LegalDocument, Readonly<Record<string, LegalBody>>>
> = {
  terms: {
    "2026-12-27": { en: TermsEn20261227, ms: TermsMs20261227 },
  },
  privacy: {
    "2026-12-27": { en: PrivacyEn20261227, ms: PrivacyMs20261227 },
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
