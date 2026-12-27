import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { GET as getOrgDashboard } from "@/app/api/v1/organizations/[orgId]/dashboard/route";
import { callRoute } from "@/lib/http/call-route";
import { getAuthClaims, hasOrgPermission } from "@/services/supabase/permission";
import { loadCommissionTerms } from "@/services/commission/schedule";
import { loadOrganizationPlan } from "@/services/organizations/pricing-plan";
import { TournamentWizardProvider } from "./_components/TournamentWizardContext";
import WizardShell from "./_components/WizardShell";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Wizard");
  return { title: t("createMetaTitle"), description: t("createMetaDescription") };
}

interface OrgData {
  organization: { id: string; name: string };
}

async function fetchOrg(orgId: string): Promise<OrgData | null> {
  try {
    const res = await callRoute(
      getOrgDashboard,
      `/api/v1/organizations/${orgId}/dashboard`,
      { orgId },
    );
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

export default async function CreateTournamentPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;

  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const [data, canNominate, plan] = await Promise.all([
    fetchOrg(orgId),
    hasOrgPermission(orgId, "payout.beneficiary.nominate"),
    loadOrganizationPlan(orgId),
  ]);
  const commission = await loadCommissionTerms(plan);

  if (!data) {
    notFound();
  }

  const orgName = data!.organization.name;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <TournamentWizardProvider
        orgId={orgId}
        canNominate={canNominate}
        commission={commission}
      >
        <WizardShell orgId={orgId} orgName={orgName} />
      </TournamentWizardProvider>
    </div>
  );
}
