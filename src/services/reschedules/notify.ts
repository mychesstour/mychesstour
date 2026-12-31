import { supabaseAdmin } from "@/services/supabase/admin";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { refundOption } from "./refund-option";
import { translatorFor } from "@/i18n/translator";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import {
  sendRescheduleReviewEmail,
  sendTournamentRescheduledEmail,
  type RescheduleDates,
} from "@/services/email/email";
import {
  addRecipient,
  recipientLocale,
  type EmailRecipient,
} from "@/services/email/recipients";
import {
  loadParticipantRecipientsFor,
  nameForRecipient,
} from "@/services/email/participant-recipients";

const ORG_MANAGER_ROLES = ["owner", "admin"];

async function settleAll(
  label: string,
  sends: Promise<unknown>[],
): Promise<void> {
  const results = await Promise.allSettled(sends);
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    console.error(`Failed to send ${failed}/${sends.length} ${label} email(s)`);
  }
}

export async function loadOrgManagerRecipients(
  organizationId: string,
): Promise<EmailRecipient[] | null> {
  const [membersRes, orgRes] = await Promise.all([
    supabaseAdmin
      .from("organization_staff")
      .select(
        "user:users(email, locale, ...players!user_id(first_name)), roles!inner(name)",
      )
      .eq("organization_id", organizationId),
    supabaseAdmin
      .from("organizations")
      .select("name, email")
      .eq("id", organizationId)
      .single(),
  ]);

  if (membersRes.error) {
    console.error(
      `Failed to load organization managers for ${organizationId}:`,
      membersRes.error,
    );
    return null;
  }

  const recipients = new Map<string, EmailRecipient>();
  let ownerLocale = recipientLocale(null);
  for (const m of membersRes.data) {
    if (!m.roles || !ORG_MANAGER_ROLES.includes(m.roles.name)) continue;
    const locale = recipientLocale(m.user?.locale);
    if (m.roles.name === "owner") ownerLocale = locale;
    const email = m.user?.email;
    if (!email) continue;
    recipients.set(email.toLowerCase(), {
      email,
      name: m.user?.first_name ?? "",
      locale,
    });
  }

  const org = orgRes.data;
  if (org?.email && !recipients.has(org.email.toLowerCase())) {
    recipients.set(org.email.toLowerCase(), {
      email: org.email,
      name: org.name ?? "",
      locale: ownerLocale,
    });
  }

  return [...recipients.values()];
}

export async function notifyRescheduleReviewers(
  organizationId: string,
  {
    closedAtStart,
    ...params
  }: {
    tournamentName: string;
    approved: boolean;
    dates: RescheduleDates;
    choiceDeadline?: string | null;
    rejectionReason?: string;
    closedAtStart?: boolean;
  },
): Promise<void> {
  const recipients = await loadOrgManagerRecipients(organizationId);
  if (!recipients) return;
  await settleAll(
    `reschedule review (org ${organizationId})`,
    recipients.map((r) =>
      sendRescheduleReviewEmail(
        r.email,
        {
          ...params,
          recipientName: r.name,
          rejectionReason: closedAtStart
            ? translatorFor(r.locale)("Emails.requestClosedAtStart")
            : params.rejectionReason,
        },
        r.locale,
      ),
    ),
  );
}

export async function notifyRescheduledPlayers(
  requestId: number,
  params: {
    tournamentName: string;
    dates: RescheduleDates;
    choiceDeadline: string;
    reason: string;
  },
  registrationIds?: string[],
): Promise<void> {
  let query = supabaseAdmin
    .from("tournament_reschedule_responses")
    .select(
      "registration:registrations!inner(id, tournament_id, player_id, payment:payments!current_payment_id(gross_amount_cents, ...checkout_attempts!checkout_attempt_id(payer:users!payer_user_id(email, locale, ...players!user_id(first_name)))))",
    )
    .eq("request_id", requestId);
  if (registrationIds) query = query.in("registration_id", registrationIds);
  const { data, error } = await query;

  if (error) {
    console.error(
      `Failed to load the players of reschedule request ${requestId}:`,
      error,
    );
    return;
  }

  const registrations = data.map((row) => row.registration);
  const contactsById = await loadParticipantRecipientsFor(
    registrations.flatMap((r) => (r.player_id ? [r.player_id] : [])),
  );
  if (!contactsById) return;

  const chargedBack = await loadChargedBackIds([
    ...new Set(registrations.map((r) => r.tournament_id)),
  ]);
  if (chargedBack.error) {
    console.error(
      `Failed to check chargebacks for reschedule request ${requestId} (continuing):`,
      chargedBack.error,
    );
  }

  const sends: Promise<unknown>[] = [];
  for (const registration of registrations) {
    const contacts = registration.player_id
      ? contactsById.get(registration.player_id)
      : undefined;
    if (!contacts) continue;
    const recipients = new Map(contacts.recipients);
    const payer = registration.payment?.payer;
    addRecipient(recipients, payer?.email, payer?.first_name, payer?.locale);
    for (const recipient of recipients.values()) {
      sends.push(
        sendTournamentRescheduledEmail(
          recipient.email,
          {
            ...params,
            recipientName: recipient.name,
            aboutPlayer: nameForRecipient(contacts, recipient),
            refund: refundOption(registration, chargedBack.ids),
            isPayer:
              recipient.email.toLowerCase() === payer?.email?.toLowerCase(),
          },
          recipient.locale,
        ),
      );
    }
  }

  await settleAll(`tournament rescheduled (request ${requestId})`, sends);
}

export async function notifyLateRescheduleChoices(
  requestId: number,
  registrationIds: string[],
): Promise<void> {
  const { data: request, error } = await supabaseAdmin
    .from("tournament_reschedule_requests")
    .select(
      "reason, old_start_date, old_end_date, new_start_date, new_end_date, choice_deadline, tournament:tournaments!inner(name, timezone)",
    )
    .eq("id", requestId)
    .maybeSingle();
  if (error || !request) {
    console.error(
      `Failed to load reschedule request ${requestId} for a late choice:`,
      error,
    );
    return;
  }
  await notifyRescheduledPlayers(
    requestId,
    {
      tournamentName: request.tournament.name,
      dates: {
        oldStart: request.old_start_date,
        oldEnd: request.old_end_date,
        newStart: request.new_start_date,
        newEnd: request.new_end_date,
        timeZone: resolveTimeZone(request.tournament.timezone),
      },
      choiceDeadline: request.choice_deadline ?? "",
      reason: request.reason,
    },
    registrationIds,
  );
}
