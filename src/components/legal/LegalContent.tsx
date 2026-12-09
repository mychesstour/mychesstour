import type { Locale } from "@/i18n/locales";
import { currentLegalVersion, type LegalDocument } from "@/lib/reference/legal";
import type { LegalVariant } from "./shared";
import { legalBody } from "./versions";

export type { LegalDocument };

interface Props {
  document: LegalDocument;
  locale: Locale;
  variant: LegalVariant;
  version?: string;
}

export default function LegalContent({
  document,
  locale,
  variant,
  version = currentLegalVersion(document),
}: Props) {
  const body = legalBody(document, version);
  if (!body) {
    throw new Error(`No archived ${document} text for version ${version}`);
  }
  const Content = body[locale];
  return (
    <div className="legal-text">
      <Content variant={variant} />
    </div>
  );
}
