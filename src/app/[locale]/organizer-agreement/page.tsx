import LegalPage, { legalMetadata } from "@/components/legal/LegalPage";

export function generateMetadata() {
  return legalMetadata("organizerAgreement");
}

export default function OrganizerAgreementPage() {
  return <LegalPage document="organizerAgreement" />;
}
