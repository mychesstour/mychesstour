import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import {
  getAuthClaims,
  hasOrgPermission,
} from "@/services/supabase/permission";
import { GET as listMembers } from "@/app/api/v1/organizations/[orgId]/members/route";
import { GET as getOrgDashboard } from "@/app/api/v1/organizations/[orgId]/dashboard/route";
import { GET as listInvitations } from "@/app/api/v1/organizations/[orgId]/invitations/route";
import { callRoute } from "@/lib/http/call-route";
import MembersClient, {
  type PendingInvitation,
} from "./_components/MembersClient";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgMembers");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

interface Member {
  user_id: string;
  email: string;
  first_name: string;
  last_name: string;
  avatar_url: string | null;
  role: string;
  joined_at: string;
}

interface MembersData {
  members: Member[];
  invitations: PendingInvitation[];
  orgName: string;
}

async function fetchMembers(orgId: string): Promise<MembersData | null> {
  const base = `/api/v1/organizations/${orgId}`;
  try {
    const [membersRes, dashboardRes, invitationsRes] = await Promise.all([
      callRoute(listMembers, `${base}/members`, { orgId }),
      callRoute(getOrgDashboard, `${base}/dashboard`, { orgId }),
      callRoute(listInvitations, `${base}/invitations`, { orgId }),
    ]);

    if (
      membersRes.status === 404 ||
      membersRes.status === 403 ||
      membersRes.status === 401 ||
      !membersRes.ok
    ) {
      return null;
    }

    const membersJson = await membersRes.json();
    const members: Member[] = membersJson.data ?? [];

    let orgName = (await getTranslations("OrgMembers"))("fallbackOrgName");
    if (dashboardRes.ok) {
      const dashJson = await dashboardRes.json();
      orgName = dashJson.data?.organization?.name ?? orgName;
    }

    // Only inviters may list invitations; anyone else just doesn't see them.
    let invitations: PendingInvitation[] = [];
    if (invitationsRes.ok) {
      const invitationsJson = await invitationsRes.json();
      invitations = invitationsJson.data ?? [];
    }

    return { members, invitations, orgName };
  } catch {
    return null;
  }
}

export default async function OrganizerMembersPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;

  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const data = await fetchMembers(orgId);

  if (!data) {
    notFound();
  }

  const [canInvite, canRemove] = await Promise.all([
    hasOrgPermission(orgId, "staff.invite"),
    hasOrgPermission(orgId, "staff.remove"),
  ]);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <MembersClient
        orgId={orgId}
        orgName={data.orgName}
        members={data.members}
        invitations={data.invitations}
        currentUserId={claims.id}
        canInvite={canInvite}
        canRemove={canRemove}
      />
    </div>
  );
}
