import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import { GET as getAdminDashboard } from "@/app/api/v1/admin/dashboard/route";
import { callRoute } from "@/lib/http/call-route";
import AdminDashboardClient from "./_components/AdminDashboardClient";

export const metadata: Metadata = {
  title: "Admin Dashboard",
  description: "Platform administration dashboard.",
};

interface AdminDashboardData {
  stats: {
    total_users: number;
    organizations: {
      total: number;
      pending: number;
      approved: number;
      rejected: number;
    };
    tournaments: {
      total: number;
      published: number;
      draft: number;
      cancelled: number;
    };
    total_registrations: number;
    platform_revenue_cents: number;
  };
  /** Refunds still owed that nothing is moving; null when it couldn't be checked. */
  stuck_refunds: number | null;
  pending_organizations: {
    id: string;
    name: string;
    email: string | null;
    created_at: string;
  }[];
  recent_tournaments: {
    id: string;
    name: string;
    organization_name: string | null;
    start_date: string;
    status: string;
    current_participants: number;
    max_participants: number | null;
  }[];
}

async function fetchAdminDashboard(): Promise<AdminDashboardData | null> {
  try {
    const res = await callRoute(getAdminDashboard, "/api/v1/admin/dashboard", {});
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    return null;
  }
}

export default async function AdminDashboardPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect("/auth/login");
  }

  const data = await fetchAdminDashboard();

  if (!data) {
    redirect("/");
  }

  return (
    <div className="min-h-screen bg-bg-base">
      <NavBar />
      <AdminDashboardClient data={data} />
    </div>
  );
}
