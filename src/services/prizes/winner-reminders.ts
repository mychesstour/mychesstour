import { supabaseAdmin } from "@/services/supabase/admin";
import { sendWinnersReminderEmail } from "@/services/email/email";
import { loadOrganizationRecipients } from "@/services/payouts/recipients";
import { addCalendarDays } from "@/lib/tournaments/datetime";
import { RESULTS_CORRECTION_DAYS } from "@/lib/tournaments/winners";
import { pageUrl } from "@/i18n/urls";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";

const SECOND_REMINDER_AFTER_DAYS = 7;

export interface WinnerReminderStats {
  reminders: number;
  emailed: number;
  failed: number;
}

function winnersUrl(
  organizationId: string,
  tournamentId: string,
  locale: Locale,
) {
  return pageUrl(
    `/my/organizations/${organizationId}/tournaments/${tournamentId}#winners`,
    locale,
  );
}

export async function sendWinnerReminders(): Promise<WinnerReminderStats> {
  const { data, error } = await supabaseAdmin.rpc("claim_winner_reminders", {
    p_second_after_days: SECOND_REMINDER_AFTER_DAYS,
  });
  if (error) {
    throw new Error(`claim_winner_reminders failed: ${error.message}`);
  }
  const rows = data ?? [];
  const stats: WinnerReminderStats = {
    reminders: rows.length,
    emailed: 0,
    failed: 0,
  };
  if (rows.length === 0) return stats;

  const orgIds = [...new Set(rows.map((r) => r.organization_id))];
  const { data: orgs, error: orgError } = await supabaseAdmin
    .from("organizations")
    .select("id, name")
    .in("id", orgIds);
  if (orgError) {
    console.error(
      "Winner reminders: failed to load organization names",
      orgError.message,
    );
  }
  const orgNames = new Map((orgs ?? []).map((o) => [o.id, o.name]));

  const sends: Promise<unknown>[] = [];
  for (const row of rows) {
    let recipients;
    try {
      recipients = await loadOrganizationRecipients([row.organization_id]);
    } catch (err) {
      stats.failed++;
      console.error(
        `Winner reminders: failed to load the recipients for tournament ${row.tournament_id}`,
        err instanceof Error ? err.message : err,
      );
      continue;
    }
    for (const recipient of recipients.values()) {
      sends.push(
        sendWinnersReminderEmail(
          recipient.email,
          {
            recipientName: recipient.name,
            orgName:
              orgNames.get(row.organization_id) ??
              translatorFor(recipient.locale)("Emails.organizationFallback"),
            tournamentName: row.name,
            endDate: row.end_date,
            finalAfter: addCalendarDays(row.end_date, RESULTS_CORRECTION_DAYS),
            stage: row.stage,
            platformPrizes: row.distribution === "platform",
            manageUrl: winnersUrl(
              row.organization_id,
              row.tournament_id,
              recipient.locale,
            ),
          },
          recipient.locale,
        ),
      );
    }
  }

  for (const result of await Promise.allSettled(sends)) {
    if (result.status === "fulfilled") stats.emailed++;
    else {
      stats.failed++;
      console.error(
        "Winner reminders: an email failed",
        result.reason instanceof Error ? result.reason.message : result.reason,
      );
    }
  }
  return stats;
}
