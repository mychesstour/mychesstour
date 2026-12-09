import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { GET as getOrgDashboard } from "@/app/api/v1/organizations/[orgId]/dashboard/route";
import { GET as listNominations } from "@/app/api/v1/organizations/[orgId]/nominations/route";
import { GET as listWinnersDue } from "@/app/api/v1/organizations/[orgId]/winners-due/route";
import { callRoute } from "@/lib/http/call-route";
import { getAuthClaims } from "@/services/supabase/permission";
import type { BankAccountStatus } from "@/services/payouts/bank-account";
import DashboardClient from "./_components/DashboardClient";
import type { PendingNomination } from "./_components/PendingNominations";
import type { WinnersDueTournament } from "./_components/WinnersDue";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgDashboard");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

interface DashboardData {
  organization: {
    id: string;
    name: string;
    approval_status: string;
    agreement_version: string | null;
  };
  // NULL when the organization has no active bank account. Typed here as well
  // as in DashboardClient so that dropping it from the API payload breaks the
  // build instead of silently rendering the "no bank account" banner.
  bank_account: {
    status: BankAccountStatus;
    rejection_reason: string | null;
  } | null;
  stats: {
    active_tournaments: number;
    total_registrations: number;
    total_revenue_cents: number;
    pending_payout_cents: number;
  };
  recent_tournaments: {
    id: string;
    name: string;
    start_date: string;
    current_participants: number;
    max_participants: number;
    status:
      | "draft"
      | "pending_funding"
      | "published"
      | "ongoing"
      | "completed"
      | "cancelled";
  }[];
}

async function fetchDashboard(orgId: string): Promise<DashboardData | null> {
  try {
    const res = await callRoute(
      getOrgDashboard,
      `/api/v1/organizations/${orgId}/dashboard`,
      { orgId },
    );
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 401) return null;
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

// Best-effort, and gated on payout.request: anyone who can't accept a nomination
// gets a 403 here, which simply means no panel.
async function fetchPendingNominations(
  orgId: string,
): Promise<PendingNomination[]> {
  try {
    const res = await callRoute(
      listNominations,
      `/api/v1/organizations/${orgId}/nominations`,
      { orgId },
    );
    if (!res.ok) return [];
    const json = await res.json();
    return json.data ?? [];
  } catch {
    return [];
  }
}

async function fetchWinnersDue(orgId: string): Promise<WinnersDueTournament[]> {
  try {
    const res = await callRoute(
      listWinnersDue,
      `/api/v1/organizations/${orgId}/winners-due`,
      { orgId },
    );
    if (!res.ok) return [];
    const json = await res.json();
    return json.data ?? [];
  } catch {
    return [];
  }
}

export default async function OrganizerDashboardPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;

  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const [data, pendingNominations, winnersDue] = await Promise.all([
    fetchDashboard(orgId),
    fetchPendingNominations(orgId),
    fetchWinnersDue(orgId),
  ]);

  if (!data) {
    notFound();
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <DashboardClient
        data={data}
        pendingNominations={pendingNominations}
        winnersDue={winnersDue}
      />
    </div>
  );
}
