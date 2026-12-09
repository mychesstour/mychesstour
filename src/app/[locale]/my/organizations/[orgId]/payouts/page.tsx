import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { GET as getPayouts } from "@/app/api/v1/organizations/[orgId]/payouts/route";
import { callRoute } from "@/lib/http/call-route";
import { getAuthClaims } from "@/services/supabase/permission";
import PayoutsClient, { type PayoutsData } from "./_components/PayoutsClient";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgPayouts");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function OrganizationPayoutsPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;

  const claims = await getAuthClaims();
  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const res = await callRoute(
    getPayouts,
    `/api/v1/organizations/${orgId}/payouts`,
    { orgId },
  );

  // The dashboard's Pending Payout stat links here for every member, but only
  // owners and admins hold payout.view. Back to the dashboard, not a 404.
  if (!res.ok) {
    redirect(await localePath(`/my/organizations/${orgId}`));
  }

  const json = (await res.json()) as { data: PayoutsData };

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PayoutsClient orgId={orgId} data={json.data} />
    </div>
  );
}
