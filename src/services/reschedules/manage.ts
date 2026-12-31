import { createClient } from "@/services/supabase/server";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { openToChoice } from "./refund-option";

export interface ManageReschedule {
  pending: { new_start_date: string; new_end_date: string } | null;
  approved: {
    old_start_date: string;
    old_end_date: string;
    new_start_date: string;
    new_end_date: string;
    choice_deadline: string;
    kept: number;
    refunded: number;
    waiting: number;
  } | null;
}

type RequestRow = {
  status: string;
  old_start_date: string;
  old_end_date: string;
  new_start_date: string;
  new_end_date: string;
  choice_deadline: string | null;
  choices:
    | {
        choice: "keep" | "refund" | null;
        registration: {
          id: string;
          payment: {
            gross_amount_cents: number;
            refunds: { amount_cents: number }[];
          } | null;
        };
      }[]
    | null;
};

export async function loadManageReschedule(
  tournamentId: string,
): Promise<{ data: ManageReschedule } | { error: unknown }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tournament_reschedule_requests")
    .select(
      "status, old_start_date, old_end_date, new_start_date, new_end_date, choice_deadline, choices:tournament_reschedule_responses(choice, registration:registrations(id, payment:payments!current_payment_id(gross_amount_cents, refunds!refunds_payment_id_registration_id_fkey(amount_cents))))",
    )
    .eq("tournament_id", tournamentId)
    .in("status", ["pending", "approved"])
    .order("requested_at", { ascending: false });

  if (error) return { error };

  const rows = (data ?? []) as RequestRow[];
  const pending = rows.find((r) => r.status === "pending");
  const approved = rows.find(
    (r) => r.status === "approved" && r.choice_deadline,
  );
  let choices = approved?.choices ?? [];
  if (choices.length > 0) {
    const chargedBack = await loadChargedBackIds([tournamentId]);
    if (chargedBack.error) return { error: chargedBack.error };
    choices = openToChoice(choices, chargedBack.ids);
  }

  return {
    data: {
      pending: pending
        ? {
            new_start_date: pending.new_start_date,
            new_end_date: pending.new_end_date,
          }
        : null,
      approved:
        approved && approved.choice_deadline
          ? {
              old_start_date: approved.old_start_date,
              old_end_date: approved.old_end_date,
              new_start_date: approved.new_start_date,
              new_end_date: approved.new_end_date,
              choice_deadline: approved.choice_deadline,
              kept: choices.filter((c) => c.choice === "keep").length,
              refunded: choices.filter((c) => c.choice === "refund").length,
              waiting: choices.filter((c) => c.choice === null).length,
            }
          : null,
    },
  };
}
