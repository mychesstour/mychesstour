import { supabaseAdmin } from "@/services/supabase/admin";
import {
  REFUND_SUMMARY_MAX_WAIT,
  sendRefundSummary,
} from "@/services/refunds/notify";

const SUMMARY_LIMIT = 50;

const SUMMARY_CONCURRENCY = 5;

export async function sendDueRefundSummaries(): Promise<number> {
  const { data, error } = await supabaseAdmin
    .rpc("list_due_refund_summaries", { p_max_wait: REFUND_SUMMARY_MAX_WAIT })
    .limit(SUMMARY_LIMIT);
  if (error) {
    console.error("Refund summaries: couldn't load the due ones", error);
    return 0;
  }

  for (let i = 0; i < data.length; i += SUMMARY_CONCURRENCY) {
    await Promise.all(
      data
        .slice(i, i + SUMMARY_CONCURRENCY)
        .map((due) => sendRefundSummary(due.payer_user_id, due.tournament_id)),
    );
  }
  return data.length;
}
