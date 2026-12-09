import LegalPage, { legalMetadata } from "@/components/legal/LegalPage";

interface Props {
  params: Promise<{ version: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { version } = await params;
  return legalMetadata("terms", version);
}

export default async function TermsVersionPage({ params }: Props) {
  const { version } = await params;
  return <LegalPage document="terms" version={version} />;
}
