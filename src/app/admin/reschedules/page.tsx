import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { openToChoice } from "@/services/reschedules/refund-option";
import ReschedulesClient from "./_components/ReschedulesClient";

export const metadata: Metadata = {
  title: "Tournament Reschedules",
  description:
    "Review organizer requests to move paid tournaments to new dates.",
};

export type RescheduleStatus = "pending" | "approved" | "rejected";

export interface RescheduleRequest {
  id: number;
  reason: string;
  status: RescheduleStatus;
  review_note: string | null;
  old_start_date: string;
  old_end_date: string;
  new_start_date: string;
  new_end_date: string;
  choice_deadline: string | null;
  requested_at: string;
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
      `id, reason, status, review_note, old_start_date, old_end_date,
       new_start_date, new_end_date, choice_deadline, requested_at,
       tournament:tournaments(id, name, timezone,
         organization:organizations!organization_id(id, name)),
       requester:users!requested_by(...players!user_id(first_name, last_name)),
       choices:tournament_reschedule_responses(choice, registration:registrations(id, payment:payments!current_payment_id(gross_amount_cents, refunds!refunds_payment_id_registration_id_fkey(amount_cents))))`,
    )
    .order("requested_at", { ascending: false });

  if (error) {
    redirect("/");
  }

  const chargedBack = await loadChargedBackIds([
    ...new Set(rows.flatMap((r) => (r.tournament ? [r.tournament.id] : []))),
  ]);
  if (chargedBack.error) {
    console.error(
      "/admin/reschedules: failed to check chargebacks (continuing)",
      chargedBack.error,
    );
  }

  const requests: RescheduleRequest[] = rows.map((r) => ({
    ...r,
    choices: openToChoice(r.choices, chargedBack.ids).map(({ choice }) => ({
      choice,
    })),
  }));

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <ReschedulesClient requests={requests} />
    </div>
  );
}
