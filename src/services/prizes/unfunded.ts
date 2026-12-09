import { supabaseAdmin } from "@/services/supabase/admin";
import {
  sendFundingDeadlineReminderEmail,
  sendUnfundedTournamentCancelledEmail,
} from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { loadOrganizationRecipients } from "@/services/payouts/recipients";
import { translatorFor } from "@/i18n/translator";
import { pageUrl } from "@/i18n/urls";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { loadPrizePoolPosition } from "./pool";
import { notifyAdminsOfPrizes } from "./notify";
import { queuePrizePoolReturn } from "./returns";

export interface PendingFundingTournament {
  id: string;
  name: string;
  organization_id: string | null;
  timezone: string;
  start_date: string;
  registration_deadline: string;
  funding_reminder_sent_at: string | null;
  organization: { name: string | null } | null;
}

export type ReminderOutcome = "reminded" | "already_reminded" | "error";

export async function remindUnfundedTournament(
  tournament: PendingFundingTournament,
  stage: "deadline_near" | "deadline_passed",
): Promise<ReminderOutcome> {
  const { data: claimed, error } = await supabaseAdmin.rpc(
    "claim_funding_reminder",
    {
      p_tournament_id: tournament.id,
    },
  );
  if (error) {
    console.error(
      `Tournament ${tournament.id}: failed to claim the funding reminder`,
      error.message,
    );
    return "error";
  }
  if (!claimed) return "already_reminded";
  if (!tournament.organization_id) return "reminded";

  const pool = await loadPrizePoolPosition(tournament.id);
  const unfundedCents = pool.ok
    ? Math.max(0, pool.position.declared_cents - pool.position.funded_cents)
    : 0;
  const recipients = await loadOrganizationRecipients([
    tournament.organization_id,
  ]);
  const orgId = tournament.organization_id;

  await sendToAll(
    recipients,
    (r) =>
      sendFundingDeadlineReminderEmail(
        r.email,
        {
          recipientName: r.name,
          orgName:
            tournament.organization?.name ??
            translatorFor(r.locale)("Emails.organizationFallback"),
          tournamentName: tournament.name,
          stage,
          unfundedCents,
          registrationDeadline: tournament.registration_deadline,
          startDate: tournament.start_date,
          timeZone: resolveTimeZone(tournament.timezone),
          manageUrl: pageUrl(
            `/my/organizations/${orgId}/tournaments/${tournament.id}`,
            r.locale,
          ),
        },
        r.locale,
      ),
    `funding deadline reminder (${tournament.id})`,
  );
  return "reminded";
}

export async function cancelUnfundedTournament(
  tournament: PendingFundingTournament,
): Promise<boolean> {
  const { data: cancelled, error } = await supabaseAdmin.rpc(
    "cancel_unfunded_tournament",
    {
      p_tournament_id: tournament.id,
    },
  );
  if (error) {
    console.error(
      `Tournament ${tournament.id}: failed to cancel it as unfunded`,
      error.message,
    );
    return false;
  }
  if (!cancelled) return false;

  const queued = await queuePrizePoolReturn(tournament.id);
  if ("error" in queued) {
    console.error(
      `Tournament ${tournament.id}: cancelled, but its prize pool return wasn't queued; the daily run retries`,
      queued.error.message,
    );
  }

  const pool = await loadPrizePoolPosition(tournament.id);
  const fundedCents = pool.ok ? pool.position.funded_cents : 0;
  await Promise.all([
    notifyOrganizerOfCancellation(tournament, fundedCents),
    notifyAdminsOfPrizes(tournament.id, "unfunded_cancelled", fundedCents),
  ]);
  return true;
}

async function notifyOrganizerOfCancellation(
  tournament: PendingFundingTournament,
  fundedCents: number,
): Promise<void> {
  if (!tournament.organization_id) return;
  const orgId = tournament.organization_id;
  const recipients = await loadOrganizationRecipients([orgId]);
  await sendToAll(
    recipients,
    (r) =>
      sendUnfundedTournamentCancelledEmail(
        r.email,
        {
          recipientName: r.name,
          orgName:
            tournament.organization?.name ??
            translatorFor(r.locale)("Emails.organizationFallback"),
          tournamentName: tournament.name,
          startDate: tournament.start_date,
          fundedCents,
          tournamentsUrl: pageUrl(`/my/organizations/${orgId}`, r.locale),
        },
        r.locale,
      ),
    `unfunded tournament cancelled (${tournament.id})`,
  );
}
