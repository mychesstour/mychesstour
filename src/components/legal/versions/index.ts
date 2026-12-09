import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import type { LegalDocument } from "@/lib/reference/legal";
import type { LegalContentProps } from "../shared";
import OrganizerAgreementEn20261209 from "./organizer-agreement/2026-12-09/OrganizerAgreementEn";
import OrganizerAgreementMs20261209 from "./organizer-agreement/2026-12-09/OrganizerAgreementMs";
import PrivacyEn20261209 from "./privacy/2026-12-09/PrivacyEn";
import PrivacyMs20261209 from "./privacy/2026-12-09/PrivacyMs";
import TermsEn20261209 from "./terms/2026-12-09/TermsEn";
import TermsMs20261209 from "./terms/2026-12-09/TermsMs";

type LegalBody = Readonly<Record<Locale, ComponentType<LegalContentProps>>>;

export const LEGAL_VERSIONS: Readonly<
  Record<LegalDocument, Readonly<Record<string, LegalBody>>>
> = {
  terms: {
    "2026-12-09": { en: TermsEn20261209, ms: TermsMs20261209 },
  },
  privacy: {
    "2026-12-09": { en: PrivacyEn20261209, ms: PrivacyMs20261209 },
  },
  organizerAgreement: {
    "2026-12-09": {
      en: OrganizerAgreementEn20261209,
      ms: OrganizerAgreementMs20261209,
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
