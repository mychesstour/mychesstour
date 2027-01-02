import { hasOrgPermission } from "@/services/supabase/permission";
import OrgDashboardShell from "./_components/OrgDashboardShell";

export default async function OrganizationLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;
  const [canReadPayouts, canUpdateOrg] = await Promise.all([
    hasOrgPermission(orgId, "payout.read"),
    hasOrgPermission(orgId, "org.update"),
  ]);

  return (
    <OrgDashboardShell
      orgId={orgId}
      canReadPayouts={canReadPayouts}
      canUpdateOrg={canUpdateOrg}
    >
      {children}
    </OrgDashboardShell>
  );
}
