import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import ApplicationsClient from "./_components/ApplicationsClient";
import {
  APPLICATIONS_EMBED,
  toApplicationSummary,
} from "@/services/organizations/application";

export const metadata: Metadata = {
  title: "Organizer Applications",
  description: "Review and manage organizer applications.",
};

export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface Application {
  id: string;
  name: string;
  description: string | null;
  email: string | null;
  phone: string | null;
  approval_status: ApprovalStatus;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface ApplicationCounts {
  pending: number;
  approved: number;
  rejected: number;
  total: number;
}

interface ApplicationsData {
  counts: ApplicationCounts;
  applications: Application[];
}

export default async function AdminApplicationsPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect("/auth/login");
  }

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.org_application.read" },
  );

  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data: rows, error } = await supabaseAdmin
    .from("organizations")
    .select(`id, name, description, email, phone, created_at, ${APPLICATIONS_EMBED}`)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  if (error) {
    redirect("/");
  }

  const applications: Application[] = (rows ?? []).map((row) => ({
    ...toApplicationSummary(row),
    description: row.description,
    email: row.email,
    phone: row.phone,
  }));

  const data: ApplicationsData = {
    counts: {
      pending: applications.filter((a) => a.approval_status === "pending").length,
      approved: applications.filter((a) => a.approval_status === "approved").length,
      rejected: applications.filter((a) => a.approval_status === "rejected").length,
      total: applications.length,
    },
    applications,
  };

  return (
    <div className="min-h-screen bg-bg-base">
      <NavBar />
      <ApplicationsClient data={data} />
    </div>
  );
}
