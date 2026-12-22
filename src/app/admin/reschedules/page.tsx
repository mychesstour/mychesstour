import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import ReschedulesClient from "./_components/ReschedulesClient";

export const metadata: Metadata = {
  title: "Tournament Reschedules",
  description:
    "Review organizer requests to move paid tournaments to new dates.",
};

export type RescheduleStatus = "pending" | "approved" | "rejected";

export interface RescheduleRequest {
  id: string;
  reason: string;
  status: RescheduleStatus;
  rejection_reason: string | null;
  old_start_date: string;
  old_end_date: string;
  new_start_date: string;
  new_end_date: string;
  choice_deadline: string | null;
  created_at: string;
  tournament: {
    id: string;
    name: string;
    timezone: string;
    organization: { id: string; name: string } | null;
  } | null;
  requester: { first_name: string | null; last_name: string | null } | null;
  choices: { choice: "keep" | "refund" | null }[];
}

export default async function AdminReschedulesPage() {
  const claims = await getAuthClaims();
  if (!claims) {
    redirect("/auth/login");
  }

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.tournament_reschedule.read" },
  );

  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data: rows, error } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select(
      `id, reason, status, rejection_reason, old_start_date, old_end_date,
       new_start_date, new_end_date, choice_deadline, created_at,
       tournament:tournaments(id, name, timezone,
         organization:organizations!organization_id(id, name)),
       requester:users!requested_by(...player_profiles!user_id(first_name, last_name)),
       choices:tournament_reschedule_choices(choice)`,
    )
    .order("created_at", { ascending: false });

  if (error) {
    redirect("/");
  }

  const requests: RescheduleRequest[] = rows ?? [];

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <ReschedulesClient requests={requests} />
    </div>
  );
}
