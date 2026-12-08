import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import PlayerDashboardShell from "@/app/[locale]/my/_components/PlayerDashboardShell";
import PublicProfile from "./_components/PublicProfile";
import { getPublicProfile } from "./_data/getPublicProfile";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings");
  return {
    title: t("profileMetaTitle"),
    description: t("profileMetaDescription"),
  };
}

export default async function ProfilePage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const profile = await getPublicProfile(claims.id);

  if (!profile) {
    redirect(await localePath("/auth/login"));
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PlayerDashboardShell>
        <PublicProfile profile={profile} isOwner={true} />
      </PlayerDashboardShell>
    </div>
  );
}
