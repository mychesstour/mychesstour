import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import CancellationsClient from "./_components/CancellationsClient";

export const metadata: Metadata = {
  title: "Tournament Cancellations",
  description: "Review organizer requests to cancel published tournaments.",
};

export type RequestStatus = "pending" | "approved" | "rejected";

interface Organization {
  id: string;
  name: string;
}

interface TournamentRef {
  id: string;
  name: string;
  start_date: string | null;
  organization: Organization | null;
}

interface Requester {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

export interface CancellationRequest {
  id: string;
  reason: string;
  status: RequestStatus;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  tournament: TournamentRef | null;
  requester: Requester | null;
}

export interface CancellationCounts {
  pending: number;
  approved: number;
  rejected: number;
  total: number;
}

export default async function AdminCancellationsPage() {
  const claims = await getAuthClaims();
  if (!claims) {
    redirect("/auth/login");
  }

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.tournament_cancellation.read" },
  );

  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data: rows, error } = await supabaseAdmin
    .from("tournament_cancellation_requests")
    .select(
      `id, reason, status, rejection_reason, created_at, reviewed_at,
       tournament:tournaments(id, name, start_date,
         organization:organizations!organization_id(id, name)),
       requester:users!requested_by(email, ...player_profiles!user_id(first_name, last_name))`,
    )
    .order("created_at", { ascending: false });

  if (error) {
    redirect("/");
  }

  const requests: CancellationRequest[] = rows ?? [];

  const counts: CancellationCounts = {
    pending: requests.filter((r) => r.status === "pending").length,
    approved: requests.filter((r) => r.status === "approved").length,
    rejected: requests.filter((r) => r.status === "rejected").length,
    total: requests.length,
  };

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <CancellationsClient data={{ counts, requests }} />
    </div>
  );
}
