import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getAuthClaims } from "@/services/supabase/permission";
import { GET as getAdminDashboard } from "@/app/api/v1/admin/dashboard/route";
import { callRoute } from "@/lib/http/call-route";
import AdminDashboardClient, {
  type AdminDashboardData,
} from "./_components/AdminDashboardClient";

export const metadata: Metadata = {
  title: "Admin Dashboard",
  description: "Platform administration dashboard.",
};

async function fetchAdminDashboard(): Promise<AdminDashboardData | null> {
  try {
    const res = await callRoute(
      getAdminDashboard,
      "/api/v1/admin/dashboard",
      {},
    );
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

  return <AdminDashboardClient data={data} />;
}
