import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import TournamentManageClient from "../_components/TournamentManageClient";
import { getTournamentManageData } from "../_data/getTournamentManageData";
import { hasOrgPermission } from "@/services/supabase/permission";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ orgId: string; id: string }>;
}): Promise<Metadata> {
  const { orgId, id } = await params;
  const result = await getTournamentManageData(orgId, id);
  const t = await getTranslations("OrgManage");

  return {
    title: result.ok
      ? t("metaTitle", { name: result.data.tournament.name })
      : t("metaFallback"),
    description: t("metaDescription"),
  };
}

export default async function TournamentManagePage({
  params,
}: {
  params: Promise<{ orgId: string; id: string }>;
}) {
  const { orgId, id } = await params;

  const result = await getTournamentManageData(orgId, id);

  if (!result.ok) {
    if (result.status === 401) {
      redirect(await localePath("/auth/login"));
    }
    notFound();
  }

  const {
    tournament,
    stats,
    participants,
    cancellationPending,
    reschedule,
    hasPaidRegistration,
    refunds,
    chargebacks,
  } = result.data;
  const canCancel = await hasOrgPermission(orgId, "tournament.cancel");

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <TournamentManageClient
        orgId={orgId}
        tournament={tournament}
        stats={stats}
        participants={participants}
        cancellationPending={cancellationPending}
        canCancel={canCancel}
        reschedule={reschedule}
        hasPaidRegistration={hasPaidRegistration}
        refunds={refunds}
        chargebacks={chargebacks}
      />
    </div>
  );
}
