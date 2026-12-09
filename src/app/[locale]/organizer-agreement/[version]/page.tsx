import LegalPage, { legalMetadata } from "@/components/legal/LegalPage";

interface Props {
  params: Promise<{ version: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { version } = await params;
  return legalMetadata("organizerAgreement", version);
}

export default async function OrganizerAgreementVersionPage({ params }: Props) {
  const { version } = await params;
  return <LegalPage document="organizerAgreement" version={version} />;
}
