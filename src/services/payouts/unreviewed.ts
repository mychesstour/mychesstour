import { supabaseAdmin } from "@/services/supabase/admin";
import { notifyEarlyPayoutReviewed } from "./notify";

export interface UnreviewedRequestStats {
  closed: number;
}

export async function closeUnreviewedEarlyRequests(): Promise<UnreviewedRequestStats> {
  const { data, error } = await supabaseAdmin.rpc(
    "close_unreviewed_early_payout_requests",
  );
  if (error) {
    throw new Error(
      `close_unreviewed_early_payout_requests failed: ${error.message}`,
    );
  }
  const requestIds = data ?? [];
  await Promise.all(requestIds.map((id) => notifyEarlyPayoutReviewed(id)));
  return { closed: requestIds.length };
}
