import { supabaseAdmin } from "@/services/supabase/admin";

interface RegistrationStatuses {
  id: string;
  status: string;
  tournamentStatus: string;
}

type RescheduleRow = {
  registration_id: string;
  choice: "keep" | "refund" | null;
  request: {
    status: string;
    old_start_date: string;
    old_end_date: string;
    new_start_date: string;
    new_end_date: string;
    choice_deadline: string | null;
    reviewed_at: string | null;
  };
};

export interface RegistrationReschedule {
  old_start_date: string;
  old_end_date: string;
  new_start_date: string;
  new_end_date: string;
  choice_deadline: string;
  choice: "keep" | "refund" | null;
  open: boolean;
}

export async function reschedulesFor(
  rows: RegistrationStatuses[],
  now: Date,
): Promise<Map<string, RegistrationReschedule>> {
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return new Map();

  const { data, error } = await supabaseAdmin
    .from("tournament_reschedule_responses")
    .select(
      "registration_id, choice, request:tournament_reschedule_requests!inner(status, old_start_date, old_end_date, new_start_date, new_end_date, choice_deadline, reviewed_at)",
    )
    .in("registration_id", ids)
    .eq("request.status", "approved");
  if (error) {
    console.warn("reschedulesFor: lookup failed (continuing without):", error);
    return new Map();
  }

  const statusById = new Map(rows.map((r) => [r.id, r]));
  const latest = new Map<string, RescheduleRow>();
  for (const row of (data ?? []) as RescheduleRow[]) {
    const seen = latest.get(row.registration_id);
    if (
      !seen ||
      (row.request.reviewed_at ?? "") > (seen.request.reviewed_at ?? "")
    ) {
      latest.set(row.registration_id, row);
    }
  }

  const result = new Map<string, RegistrationReschedule>();
  for (const [registrationId, row] of latest) {
    const deadline = row.request.choice_deadline;
    if (!deadline) continue;
    const status = statusById.get(registrationId);
    result.set(registrationId, {
      old_start_date: row.request.old_start_date,
      old_end_date: row.request.old_end_date,
      new_start_date: row.request.new_start_date,
      new_end_date: row.request.new_end_date,
      choice_deadline: deadline,
      choice: row.choice,
      open:
        new Date(deadline) > now &&
        row.choice !== "refund" &&
        status?.status === "confirmed" &&
        status?.tournamentStatus !== "cancelled",
    });
  }
  return result;
}
