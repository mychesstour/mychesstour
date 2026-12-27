import { supabaseAdmin } from "@/services/supabase/admin";
import { translatorFor } from "@/i18n/translator";
import {
  type AdminPayoutAlert,
  sendAdminPayoutAlertEmail,
  sendBeneficiaryNominationEmail,
  sendNominationResponseEmail,
  sendPayoutReviewEmail,
} from "@/services/email/email";
import { sendToAll } from "@/services/email/recipients";
import { EARLY_PAYOUT_CLOSED_NOTE, PAYOUT_MAX_FAILURES } from "./constants";
import { describePayoutFailure } from "./failure-reason";
import {
  loadOrganizationRecipients,
  loadPlatformAdminRecipients,
} from "./recipients";

interface AdminAlertSubject {
  tournamentName: string | null;
  organizationName: string | null;
  amountCents: number;
}

async function alertAdmins(
  label: string,
  alert: AdminPayoutAlert,
  subject: AdminAlertSubject,
  detail: string | undefined,
  path: string,
): Promise<void> {
  const recipients = await loadPlatformAdminRecipients("platform.payout.read");
  if (recipients.size === 0) {
    console.error(`${label}: no platform admins to alert (${alert})`);
    return;
  }
  await sendToAll(
    recipients,
    (r) =>
      sendAdminPayoutAlertEmail(r.email, {
        alert,
        recipientName: r.name,
        tournamentName: subject.tournamentName ?? "Unknown tournament",
        organizationName: subject.organizationName ?? "Unknown organization",
        amountCents: subject.amountCents,
        detail,
        path,
      }),
    `admin payout alert(s) for ${label.toLowerCase()}`,
  );
}

export async function notifyAdminsOfEarlyRequest(
  requestId: number,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("early_payout_requests")
      .select(
        "amount_cents, reason, tournament:tournaments(name, organizer:organizations!organization_id(name))",
      )
      .eq("id", requestId)
      .single();
    if (error || !data) {
      console.error(
        `Early payout request ${requestId}: failed to load admin alert data`,
        error?.message,
      );
      return;
    }
    await alertAdmins(
      `Early payout request ${requestId}`,
      "early_request",
      {
        tournamentName: data.tournament?.name ?? null,
        organizationName: data.tournament?.organizer?.name ?? null,
        amountCents: data.amount_cents,
      },
      `Reason given: ${data.reason}`,
      `/admin/payouts/${requestId}`,
    );
  } catch (err) {
    console.error(
      `Early payout request ${requestId}: admin alert failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

async function nextStepAfterFailure(payout: {
  tournament_id: string;
  recipient_org_bank_acc_id: string | null;
  early_payout_request_id: number | null;
  sent_at: string | null;
}): Promise<string | null> {
  if (payout.early_payout_request_id !== null) {
    return "It was an early payout, so it isn't tried again automatically. Use Retry send before the tournament ends; after that, the money goes out in the automatic payout.";
  }
  if (payout.sent_at === null || payout.recipient_org_bank_acc_id === null) {
    return null;
  }
  const { data: failures, error } = await supabaseAdmin.rpc(
    "payout_failures_in_a_row",
    {
      p_tournament_id: payout.tournament_id,
      p_bank_acc_id: payout.recipient_org_bank_acc_id,
    },
  );
  if (error) {
    console.error(
      `Tournament ${payout.tournament_id}: failed to count its failed payouts`,
      error.message,
    );
    return null;
  }
  return failures < PAYOUT_MAX_FAILURES
    ? `Failure ${failures} of ${PAYOUT_MAX_FAILURES} to this bank account. The next daily run tries again.`
    : `It has failed ${failures} times in a row to this bank account, so the daily run has stopped trying. It starts again when the organization changes its bank account, or when a payout you send by hand goes through.`;
}

export async function notifyAdminsOfFailedPayout(
  payoutId: string,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("payouts")
      .select(
        `amount_cents, tournament_id, recipient_org_bank_acc_id, early_payout_request_id, sent_at, failure_reason,
         tournament:tournaments(name),
         recipient:organizations!payouts_recipient_org_id_fkey(name)`,
      )
      .eq("id", payoutId)
      .single();
    if (error || !data) {
      console.error(
        `Payout ${payoutId}: failed to load admin alert data`,
        error?.message,
      );
      return;
    }
    const nextStep = await nextStepAfterFailure(data);
    await alertAdmins(
      `Payout ${payoutId}`,
      "payout_failed",
      {
        tournamentName: data.tournament?.name ?? null,
        organizationName: data.recipient?.name ?? null,
        amountCents: data.amount_cents,
      },
      [describePayoutFailure(data.failure_reason, "en"), nextStep]
        .filter(Boolean)
        .join(" "),
      data.early_payout_request_id === null
        ? "/admin/payouts"
        : `/admin/payouts/${data.early_payout_request_id}`,
    );
  } catch (err) {
    console.error(
      `Payout ${payoutId}: admin alert failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyBeneficiaryNominated(
  tournamentId: string,
  nomineeOrgId: string,
): Promise<void> {
  try {
    const [tournamentRes, nomineeRes] = await Promise.all([
      supabaseAdmin
        .from("tournaments")
        .select("name, organizer:organizations!organization_id(name)")
        .eq("id", tournamentId)
        .single(),
      supabaseAdmin.from("organizations").select("name").eq("id", nomineeOrgId).single(),
    ]);
    const error = tournamentRes.error ?? nomineeRes.error;
    if (error || !tournamentRes.data || !nomineeRes.data) {
      console.error(
        `Tournament ${tournamentId}: failed to load nomination email data`,
        error?.message,
      );
      return;
    }
    const tournament = tournamentRes.data;
    const nominee = nomineeRes.data as { name: string | null };

    const recipients = await loadOrganizationRecipients([nomineeOrgId]);
    await sendToAll(
      recipients,
      (r) =>
        sendBeneficiaryNominationEmail(r.email, {
          recipientName: r.name,
          nomineeOrgId,
          nomineeName: nominee.name ?? translatorFor(r.locale)("Emails.organizationFallback"),
          organizerName: tournament.organizer?.name ?? translatorFor(r.locale)("Emails.anOrganizationFallback"),
          tournamentName: tournament.name ?? translatorFor(r.locale)("Emails.aTournamentFallback"),
        }, r.locale),
      `nomination email(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: nomination email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyEarlyPayoutReviewed(
  requestId: number,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("early_payout_requests")
      .select(
        "status, amount_cents, review_note, tournament:tournaments(name, organization_id)",
      )
      .eq("id", requestId)
      .single();
    if (error || !data) {
      console.error(
        `Early payout request ${requestId}: failed to load review email data`,
        error?.message,
      );
      return;
    }
    if (data.status === "pending" || !data.tournament) {
      console.error(
        `Early payout request ${requestId}: review email requested for an unreviewed request`,
      );
      return;
    }
    const tournament = data.tournament;
    const outcome =
      data.status === "approved"
        ? "approved"
        : data.review_note === EARLY_PAYOUT_CLOSED_NOTE
          ? "closed"
          : "declined";

    const recipients = await loadOrganizationRecipients([tournament.organization_id]);
    await sendToAll(
      recipients,
      (r) =>
        sendPayoutReviewEmail(r.email, {
          recipientName: r.name,
          tournamentName: tournament.name ?? translatorFor(r.locale)("Emails.tournamentFallback"),
          amountCents: data.amount_cents,
          outcome,
          rejectionReason:
            outcome === "declined" ? (data.review_note ?? undefined) : undefined,
        }, r.locale),
      `payout review email(s) for early payout request ${requestId}`,
    );
  } catch (err) {
    console.error(
      `Early payout request ${requestId}: review email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyNominationResponded(
  tournamentId: string,
  nomineeOrgId: string,
  accepted: boolean,
): Promise<void> {
  try {
    const [tournamentRes, nomineeRes] = await Promise.all([
      supabaseAdmin
        .from("tournaments")
        .select("name, organization_id")
        .eq("id", tournamentId)
        .single(),
      supabaseAdmin.from("organizations").select("name").eq("id", nomineeOrgId).single(),
    ]);
    const error = tournamentRes.error ?? nomineeRes.error;
    if (error || !tournamentRes.data || !nomineeRes.data) {
      console.error(
        `Tournament ${tournamentId}: failed to load nomination response email data`,
        error?.message,
      );
      return;
    }
    const tournament = tournamentRes.data as {
      name: string | null;
      organization_id: string;
    };
    const nominee = nomineeRes.data as { name: string | null };

    const recipients = await loadOrganizationRecipients([tournament.organization_id]);
    await sendToAll(
      recipients,
      (r) =>
        sendNominationResponseEmail(r.email, {
          recipientName: r.name,
          organizerOrgId: tournament.organization_id,
          tournamentId,
          nomineeName: nominee.name ?? translatorFor(r.locale)("Emails.nomineeFallback"),
          tournamentName: tournament.name ?? translatorFor(r.locale)("Emails.tournamentFallback"),
          accepted,
        }, r.locale),
      `nomination response email(s) for tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Tournament ${tournamentId}: nomination response email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
