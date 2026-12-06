import { supabaseAdmin } from "@/services/supabase/admin";
import {
  sendCommissionChangeEmail,
  type CommissionChangeEmailKind,
} from "@/services/email/email";

const COMMISSION_EMAIL_BATCH = 100;

interface ClaimedEmail {
  id: string;
  kind: CommissionChangeEmailKind;
  email: string;
  recipient_name: string | null;
  change_id: string;
  rate: number | string;
  previous_rate: number | string | null;
  effective_at: string;
}

export interface CommissionEmailRunStats {
  claimed: number;
  sent: number;
  failed: number;
  more: boolean;
}

async function mark(
  ids: string[],
  values: { sent_at: string } | { claimed_at: null },
  what: string,
): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await supabaseAdmin
    .from("commission_change_emails")
    .update(values)
    .in("id", ids);
  if (error) {
    console.error(
      `Commission change emails: failed to record ${ids.length} as ${what}`,
      error.message,
    );
  }
}

export async function sendCommissionChangeEmails(
  limit: number = COMMISSION_EMAIL_BATCH,
): Promise<CommissionEmailRunStats> {
  const { data, error } = await supabaseAdmin.rpc(
    "claim_commission_change_emails",
    { p_limit: limit },
  );
  if (error) {
    throw new Error(`claim_commission_change_emails failed: ${error.message}`);
  }
  const rows = (data ?? []) as ClaimedEmail[];

  const results = await Promise.allSettled(
    rows.map((row) =>
      sendCommissionChangeEmail(row.email, {
        recipientName: row.recipient_name?.trim() || "there",
        kind: row.kind,
        currentRate: Number(row.previous_rate ?? row.rate),
        newRate: Number(row.rate),
        effectiveAt: row.effective_at,
      }),
    ),
  );

  const sent: string[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      sent.push(rows[i].id);
      return;
    }
    failed.push(rows[i].id);
    console.error(
      `Commission change emails: email ${rows[i].id} failed`,
      result.reason instanceof Error ? result.reason.message : result.reason,
    );
  });

  await mark(sent, { sent_at: new Date().toISOString() }, "sent");
  await mark(failed, { claimed_at: null }, "unsent");

  return {
    claimed: rows.length,
    sent: sent.length,
    failed: failed.length,
    more: rows.length === limit,
  };
}
