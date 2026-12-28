import { supabaseAdmin } from "@/services/supabase/admin";
import { notifyCancellationReviewers } from "@/services/cancellations/notify";
import { notifyRescheduleReviewers } from "@/services/reschedules/notify";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { purgeTournamentPages } from "./purge-pages";

export interface ClosedRequestStats {
  cancellations: number;
  reschedules: number;
}

async function notifyClosedCancellation(tournamentId: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("tournaments")
    .select("name, organization_id")
    .eq("id", tournamentId)
    .single();
  if (error) throw new Error(error.message);
  await notifyCancellationReviewers(data.organization_id, {
    tournamentName: data.name,
    approved: false,
    closedAtStart: true,
  });
}

async function notifyClosedReschedule(requestId: number): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select(
      "old_start_date, old_end_date, new_start_date, new_end_date, tournament:tournaments!inner(name, timezone, organization_id)",
    )
    .eq("id", requestId)
    .single();
  if (error) throw new Error(error.message);
  await notifyRescheduleReviewers(data.tournament.organization_id, {
    tournamentName: data.tournament.name,
    approved: false,
    dates: {
      oldStart: data.old_start_date,
      oldEnd: data.old_end_date,
      newStart: data.new_start_date,
      newEnd: data.new_end_date,
      timeZone: resolveTimeZone(data.tournament.timezone),
    },
    closedAtStart: true,
  });
}

export async function closeStartedRequests(): Promise<ClosedRequestStats> {
  const { data, error } = await supabaseAdmin.rpc(
    "close_started_tournament_requests",
  );
  if (error) {
    throw new Error(
      `close_started_tournament_requests failed: ${error.message}`,
    );
  }

  const stats: ClosedRequestStats = { cancellations: 0, reschedules: 0 };
  for (const row of data) {
    try {
      if (row.kind === "cancellation") {
        stats.cancellations++;
        await purgeTournamentPages(row.tournament_id);
        await notifyClosedCancellation(row.tournament_id);
      } else {
        stats.reschedules++;
        await notifyClosedReschedule(row.request_id);
      }
    } catch (err) {
      console.error(
        `Closed ${row.kind} request ${row.request_id}, but its organization wasn't emailed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return stats;
}
