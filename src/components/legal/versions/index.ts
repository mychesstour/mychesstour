import type { ComponentType } from "react";
import type { Locale } from "@/i18n/locales";
import type { LegalDocument } from "@/lib/reference/legal";
import type { LegalContentProps } from "../shared";
import OrganizerAgreementEn20261224 from "./organizer-agreement/2026-12-24/OrganizerAgreementEn";
import OrganizerAgreementMs20261224 from "./organizer-agreement/2026-12-24/OrganizerAgreementMs";
import PrivacyEn20261223 from "./privacy/2026-12-23/PrivacyEn";
import PrivacyMs20261223 from "./privacy/2026-12-23/PrivacyMs";
import TermsEn20261223 from "./terms/2026-12-23/TermsEn";
import TermsMs20261223 from "./terms/2026-12-23/TermsMs";

type LegalBody = Readonly<Record<Locale, ComponentType<LegalContentProps>>>;

export const LEGAL_VERSIONS: Readonly<
  Record<LegalDocument, Readonly<Record<string, LegalBody>>>
> = {
  terms: {
    "2026-12-23": { en: TermsEn20261223, ms: TermsMs20261223 },
  },
  privacy: {
    "2026-12-23": { en: PrivacyEn20261223, ms: PrivacyMs20261223 },
  },
  organizerAgreement: {
    "2026-12-24": {
      en: OrganizerAgreementEn20261224,
      ms: OrganizerAgreementMs20261224,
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
