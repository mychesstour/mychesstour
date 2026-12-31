import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import PlayerDashboardShell from "@/app/[locale]/my/_components/PlayerDashboardShell";
import NavBar from "@/components/NavBar";
import { localePath } from "@/i18n/server";
import { profileClaimRequestedAt } from "@/services/profile-claims/requested-at";
import { getAuthClaims } from "@/services/supabase/permission";
import ClaimProfileForm from "./_components/ClaimProfileForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ClaimProfile");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export const dynamic = "force-dynamic";

export default async function ClaimProfilePage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(
      await localePath(
        "/auth/login?redirectTo=/settings/claim-profile&message=login-required",
      ),
    );
  }

  const t = await getTranslations("ClaimProfile");

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PlayerDashboardShell>
        <div className="mx-auto max-w-2xl px-6 py-8">
          <h1 className="font-cinzel text-text-primary text-2xl font-bold tracking-wide">
            {t("heading")}
          </h1>
          <p className="font-lato text-text-secondary mt-2 mb-6 text-sm">
            {t("intro")}
          </p>
          <ClaimProfileForm
            requestedAt={await profileClaimRequestedAt(claims.id)}
          />
        </div>
      </PlayerDashboardShell>
    </div>
  );
}
