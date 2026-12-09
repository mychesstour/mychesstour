import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { NOINDEX } from "@/lib/seo/indexing";
import { getAuthClaims } from "@/services/supabase/permission";
import PublicProfile from "../_components/PublicProfile";
import { getPublicProfile } from "../_data/getPublicProfile";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ userId: string }>;
}): Promise<Metadata> {
  const { userId } = await params;
  const profile = await getPublicProfile(userId);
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
  params: Promise<{ userId: string }>;
}) {
  const { userId } = await params;
  const profile = await getPublicProfile(userId);

  if (!profile) {
    notFound();
  }

  const claims = await getAuthClaims();
  const isOwner = claims?.id === userId;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PublicProfile profile={profile} isOwner={isOwner} />
    </div>
  );
}
