import { createClient } from "@/services/supabase/server";
import type { RescheduleChoice } from "@/lib/tournaments/reschedule";
import { refundOption, type RefundOption } from "./refund-option";

export interface RescheduleForm {
  checkout_attempt_id: string;
  tournament_name: string;
  timezone: string;
  old_start_date: string;
  old_end_date: string;
  new_start_date: string;
  new_end_date: string;
  choice_deadline: string;
  players: {
    registration_id: string;
    name: string | null;
    refundable_cents: number;
    refund: RefundOption;
  }[];
}

export interface PlayerChoice {
  registration_id: string;
  choice: RescheduleChoice;
}

export async function listRescheduleForms(): Promise<RescheduleForm[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("list_my_reschedule_choices");
  if (error) throw new Error(error.message);

  const forms = new Map<string, RescheduleForm>();
  for (const row of data) {
    const {
      registration_id,
      first_name,
      last_name,
      gross_amount_cents,
      refundable_cents,
      is_charged_back,
      ...checkout
    } = row;
    const form = forms.get(row.checkout_attempt_id) ?? {
      ...checkout,
      players: [],
    };
    form.players.push({
      registration_id,
      name: [first_name, last_name].filter(Boolean).join(" ") || null,
      refundable_cents,
      refund: refundOption(
        {
          id: registration_id,
          payment: {
            gross_amount_cents,
            refunds: [{ amount_cents: gross_amount_cents - refundable_cents }],
          },
        },
        new Set(is_charged_back ? [registration_id] : []),
      ),
    });
    forms.set(row.checkout_attempt_id, form);
  }
  return [...forms.values()];
}
