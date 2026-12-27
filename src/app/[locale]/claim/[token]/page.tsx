import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAccountClaimByToken } from "@/services/guardianship/account-claims";
import ClaimClient, { type ClaimSummary } from "./_components/ClaimClient";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Claim");
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function AccountClaimPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  let claim: ClaimSummary | null = null;
  let loadFailed = false;
  try {
    const view = await getAccountClaimByToken(token);
    claim = view
      ? {
          state: view.state,
          targetEmail: view.targetEmail,
          playerFirstName: view.playerFirstName,
          guardianName: view.guardianName,
        }
      : null;
  } catch (err) {
    console.error("Account claim page: lookup failed", err);
    loadFailed = true;
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <ClaimClient token={token} claim={claim} loadFailed={loadFailed} />
    </div>
  );
}
