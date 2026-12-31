import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import PlayerDashboardShell from "@/app/[locale]/my/_components/PlayerDashboardShell";
import { profileClaimRequestedAt } from "@/services/profile-claims/requested-at";
import { getAuthClaims } from "@/services/supabase/permission";
import { GET as getProfile } from "@/app/api/v1/profile/route";
import { callRoute } from "@/lib/http/call-route";
import ProfileClient from "./_components/ProfileClient";
import type { PlayerProfile } from "@/app/[locale]/profile/types";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

async function fetchProfile(): Promise<PlayerProfile | null> {
  try {
    const res = await callRoute(getProfile, "/api/v1/profile");
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

export default async function SettingsPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const [profile, claimRequestedAt] = await Promise.all([
    fetchProfile(),
    profileClaimRequestedAt(claims.id),
  ]);

  if (!profile) {
    redirect(await localePath("/auth/login"));
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PlayerDashboardShell>
        <ProfileClient profile={profile} claimRequestedAt={claimRequestedAt} />
      </PlayerDashboardShell>
    </div>
  );
}
