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
import {
  loadOrganizationRecipients,
  loadPlatformAdminRecipients,
} from "./recipients";

export async function notifyAdminsOfPayout(
  payoutId: string,
  alert: AdminPayoutAlert,
  detail?: string,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("payouts")
      .select(
        `id, kind, amount_cents, reason,
         tournament:tournaments(name),
         organizer:organizations!organization_id(name)`,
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
    const payout = data;

    const recipients = await loadPlatformAdminRecipients("platform.payout.read");
    if (recipients.size === 0) {
      console.error(`Payout ${payoutId}: no platform admins to alert (${alert})`);
      return;
    }

    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          alert,
          recipientName: r.name,
          tournamentName: payout.tournament?.name ?? "Unknown tournament",
          organizationName: payout.organizer?.name ?? "Unknown organization",
          amountCents: payout.amount_cents,
          detail:
            detail ??
            (alert === "early_request" && payout.reason
              ? `Reason given: ${payout.reason}`
              : undefined),
          path:
            alert === "early_request"
              ? `/admin/payouts/${payout.id}`
              : "/admin/payouts",
        }),
      `admin payout alert(s) for payout ${payoutId}`,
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

export async function notifyPayoutReviewed(payoutId: string): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("payouts")
      .select(
        "id, approval, amount_cents, rejection_reason, organization_id, tournament:tournaments(name)",
      )
      .eq("id", payoutId)
      .single();
    if (error || !data) {
      console.error(
        `Payout ${payoutId}: failed to load review email data`,
        error?.message,
      );
      return;
    }
    const payout = data;
    if (payout.approval === "pending") {
      console.error(`Payout ${payoutId}: review email requested for an unreviewed payout`);
      return;
    }

    const recipients = await loadOrganizationRecipients([payout.organization_id]);
    await sendToAll(
      recipients,
      (r) =>
        sendPayoutReviewEmail(r.email, {
          recipientName: r.name,
          tournamentName: payout.tournament?.name ?? translatorFor(r.locale)("Emails.tournamentFallback"),
          amountCents: payout.amount_cents,
          approved: payout.approval === "approved",
          rejectionReason: payout.rejection_reason ?? undefined,
        }, r.locale),
      `payout review email(s) for payout ${payoutId}`,
    );
  } catch (err) {
    console.error(
      `Payout ${payoutId}: review email failed`,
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
