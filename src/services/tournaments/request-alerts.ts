import { supabaseAdmin } from "@/services/supabase/admin";
import type { Enums } from "@/services/supabase/database";
import {
  sendAdminPayoutAlertEmail,
  type AdminPayoutAlert,
} from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import {
  formatCalendarDate,
  formatCalendarDateRange,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";

type RequestKind = Enums<"tournament_request_kind">;
type Moment = "requested" | "waiting";

const REVIEW_PERMISSIONS: Record<RequestKind, string> = {
  cancellation: "platform.tournament_cancellation.review",
  reschedule: "platform.tournament_reschedule.review",
};

const REVIEW_PATHS: Record<RequestKind, string> = {
  cancellation: "/admin/cancellations",
  reschedule: "/admin/reschedules",
};

const TOURNAMENT =
  "tournament:tournaments!inner(name, start_date, timezone, organization:organizations!organization_id(name))";

async function loadRequest(kind: RequestKind, requestId: number) {
  if (kind === "cancellation") {
    const { data, error } = await supabaseAdmin
      .from("tournament_cancellation_requests")
      .select(`reason, ${TOURNAMENT}`)
      .eq("id", requestId)
      .single();
    if (error) throw new Error(error.message);
    return { ...data, moveTo: null };
  }
  const { data, error } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select(`reason, new_start_date, new_end_date, ${TOURNAMENT}`)
    .eq("id", requestId)
    .single();
  if (error) throw new Error(error.message);
  return {
    ...data,
    moveTo: formatCalendarDateRange(
      data.new_start_date,
      data.new_end_date,
      resolveTimeZone(data.tournament.timezone),
    ),
  };
}

async function alertReviewers(
  kind: RequestKind,
  requestId: number,
  moment: Moment,
): Promise<void> {
  const [request, recipients] = await Promise.all([
    loadRequest(kind, requestId),
    loadPlatformAdminRecipients(REVIEW_PERMISSIONS[kind]),
  ]);
  if (recipients.size === 0) {
    throw new Error("no platform admin can review it");
  }
  const { tournament, reason, moveTo } = request;
  const detail = [
    tournament.start_date &&
      `The tournament starts on ${formatCalendarDate(tournament.start_date)}.`,
    moveTo && `New dates: ${moveTo}.`,
    `Reason given: ${reason}`,
  ]
    .filter(Boolean)
    .join(" ");
  const alert: AdminPayoutAlert = `${kind}_${moment}`;

  await sendToAll(
    recipients,
    (r) =>
      sendAdminPayoutAlertEmail(r.email, {
        alert,
        recipientName: r.name,
        tournamentName: tournament.name,
        organizationName:
          tournament.organization?.name ?? "Unknown organization",
        detail,
        path: REVIEW_PATHS[kind],
      }),
    `${kind} request ${requestId} (${moment}) admin alert(s)`,
  );
}

export async function notifyAdminsOfRequest(
  kind: RequestKind,
  requestId: number,
): Promise<void> {
  try {
    await alertReviewers(kind, requestId, "requested");
  } catch (err) {
    console.error(
      `Admins weren't emailed about ${kind} request ${requestId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

export interface RequestReminderStats {
  reminders: number;
  failed: number;
}

export async function sendRequestReminders(): Promise<RequestReminderStats> {
  const { data, error } = await supabaseAdmin.rpc(
    "claim_tournament_request_reminders",
  );
  if (error) {
    throw new Error(
      `claim_tournament_request_reminders failed: ${error.message}`,
    );
  }

  const stats: RequestReminderStats = { reminders: data.length, failed: 0 };
  for (const row of data) {
    try {
      await alertReviewers(row.kind, row.request_id, "waiting");
    } catch (err) {
      stats.failed++;
      console.error(
        `Admins weren't reminded of ${row.kind} request ${row.request_id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return stats;
}
