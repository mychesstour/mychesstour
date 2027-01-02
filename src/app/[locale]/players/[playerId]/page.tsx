import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import PublicProfile from "@/app/[locale]/profile/_components/PublicProfile";
import { getPublicProfile } from "@/app/[locale]/profile/_data/getPublicProfile";
import NavBar from "@/components/NavBar";
import { NOINDEX } from "@/lib/seo/indexing";
import { getAppPlayerId } from "@/services/supabase/permission";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ playerId: string }>;
}): Promise<Metadata> {
  const { playerId } = await params;
  const profile = await getPublicProfile(playerId);
  const t = await getTranslations("PublicProfile");

  if (!profile) {
    return { title: t("notFound"), robots: NOINDEX };
  }

  const fullName = [profile.first_name, profile.last_name]
    .filter(Boolean)
    .join(" ");

  return {
    title: t("metaTitle", { name: fullName }),
    description: t("metaDescription", { name: fullName }),
    robots: NOINDEX,
  };
}

export default async function PlayerProfilePage({
  params,
}: {
  params: Promise<{ playerId: string }>;
}) {
  const { playerId } = await params;
  const profile = await getPublicProfile(playerId);

  if (!profile) {
    notFound();
  }

  const isOwner = (await getAppPlayerId()) === playerId;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PublicProfile profile={profile} isOwner={isOwner} />
    </div>
  );
}
