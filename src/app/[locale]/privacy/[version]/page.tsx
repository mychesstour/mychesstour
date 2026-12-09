import LegalPage, { legalMetadata } from "@/components/legal/LegalPage";

interface Props {
  params: Promise<{ version: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { version } = await params;
  return legalMetadata("privacy", version);
}

export default async function PrivacyVersionPage({ params }: Props) {
  const { version } = await params;
  return <LegalPage document="privacy" version={version} />;
}
