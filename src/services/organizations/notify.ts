import { supabaseAdmin } from "@/services/supabase/admin";
import {
  type MemberInvitationRole,
  sendAdminPayoutAlertEmail,
  sendInvitationResponseEmail,
  sendMemberInvitationEmail,
  sendOrganizerApplicationReviewEmail,
  sendPricingPlanChangedEmail,
} from "@/services/email/email";
import {
  addRecipient,
  type EmailRecipient,
  recipientLocale,
  sendToAll,
} from "@/services/email/recipients";
import { loadPlatformAdminRecipients } from "@/services/payouts/recipients";
import { invitationUrl, personName } from "./invitations";
import { latestApplication } from "./application";
import { rejectedDocumentsDeletedAt } from "@/lib/organizations/document-retention";
import { translatorFor } from "@/i18n/translator";
import type { Locale } from "@/i18n/locales";
import { latestPlan, type PricingPlan } from "@/lib/reference/pricing-plan";
import { loadCommissionTerms } from "@/services/commission/schedule";

export async function notifyAdminsOfApplication(
  organization: { id: string; name: string },
  alert: "application_submitted" | "application_resubmitted",
): Promise<void> {
  try {
    const recipients = await loadPlatformAdminRecipients(
      "platform.org_application.review",
    );
    if (recipients.size === 0) {
      throw new Error("no platform admin can review it");
    }
    await sendToAll(
      recipients,
      (r) =>
        sendAdminPayoutAlertEmail(r.email, {
          alert,
          recipientName: r.name,
          organizationName: organization.name,
          detail: "The applicant can't create tournaments until it is approved.",
          path: `/admin/applications/${organization.id}`,
        }),
      `application admin alert(s) for organization ${organization.id}`,
    );
  } catch (err) {
    console.error(
      `Admins weren't emailed about the application of organization ${organization.id}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyApplicationReviewed(orgId: string): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("organizations")
      .select(
        `id, name, email,
         applications:organization_applications(id, status, review_note, reviewed_at, entity_type),
         plans:organization_pricing_plans(id, plan, created_at),
         applicant:users!created_by(email, locale, ...players!user_id(first_name))`,
      )
      .eq("id", orgId)
      .single();
    if (error || !data) {
      console.error(
        `Organization ${orgId}: failed to load application review email data`,
        error?.message,
      );
      return;
    }
    const org = data;
    const application = latestApplication(org.applications);
    if (!application || application.status === "pending") {
      console.error(
        `Organization ${orgId}: review email requested for an unreviewed application`,
      );
      return;
    }

    const approved = application.status === "approved";
    const recipients = new Map<string, EmailRecipient>();
    const applicantLocale = org.applicant?.locale;
    addRecipient(
      recipients,
      org.applicant?.email,
      org.applicant?.first_name,
      applicantLocale,
    );
    if (approved) addRecipient(recipients, org.email, org.name, applicantLocale);
    if (recipients.size === 0) {
      console.error(`Organization ${orgId}: no address to send the review email to`);
      return;
    }

    const plan = latestPlan(org.plans);
    const pricing = approved
      ? {
          plan,
          terms: await loadCommissionTerms(plan),
          sportsBodyNotVerified:
            application.entity_type === "sports_body" && plan === "standard",
        }
      : undefined;

    await sendToAll(
      recipients,
      (r) =>
        sendOrganizerApplicationReviewEmail(
          r.email,
          {
            recipientName: r.name,
            organizationName: org.name ?? "",
            orgId: org.id,
            approved,
            rejectionReason: application.review_note ?? undefined,
            documentsDeletedAt:
              !approved && application.reviewed_at
                ? rejectedDocumentsDeletedAt(application.reviewed_at)
                : undefined,
            pricing,
          },
          r.locale,
        ),
      `application review email(s) for organization ${orgId}`,
    );
  } catch (err) {
    console.error(
      `Organization ${orgId}: application review email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyMemberInvited(params: {
  orgId: string;
  inviterId: string;
  email: string;
  role: MemberInvitationRole;
  token: string;
  inviterLocale: Locale;
}): Promise<boolean> {
  const { orgId, inviterId, email, role, token, inviterLocale } = params;
  try {
    const [
      { data: org, error: orgError },
      { data: inviter, error: inviterError },
      { data: recipient, error: recipientError },
    ] = await Promise.all([
      supabaseAdmin.from("organizations").select("name").eq("id", orgId).single(),
      supabaseAdmin
        .from("players")
        .select("first_name, last_name")
        .eq("user_id", inviterId)
        .maybeSingle(),
      supabaseAdmin
        .from("users")
        .select("locale, ...players!user_id(first_name)")
        .eq("email", email)
        .is("deleted_at", null)
        .maybeSingle(),
    ]);
    const loadError = orgError ?? inviterError ?? recipientError;
    if (loadError || !org) {
      console.error(
        `Organization ${orgId}: failed to load member invitation email data`,
        loadError?.message,
      );
      return false;
    }

    const locale = recipient
      ? recipientLocale(recipient.locale)
      : inviterLocale;
    await sendMemberInvitationEmail(
      email,
      {
        recipientName: recipient?.first_name?.trim() ?? "",
        inviterName:
          personName(
            inviter as { first_name: string | null; last_name: string | null } | null,
          ) ?? translatorFor(locale)("Emails.teammateFallback"),
        organizationName: (org as { name: string }).name,
        role,
        invitationUrl: invitationUrl(token, locale),
      },
      locale,
    );
    return true;
  } catch (err) {
    console.error(
      `Organization ${orgId}: member invitation email failed`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

export async function notifyInvitationResponded(
  invitationId: string,
  responderId: string | null,
): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from("organization_invitations")
      .select(
        `id, email, status, organization_id,
         roles(name),
         organizations(name),
         inviter:users!invited_by(email, deleted_at, locale, ...players!user_id(first_name))`,
      )
      .eq("id", invitationId)
      .single();
    if (error || !data) {
      console.error(
        `Invitation ${invitationId}: failed to load response email data`,
        error?.message,
      );
      return;
    }

    const inv = data;
    if (inv.status !== "accepted" && inv.status !== "declined") {
      console.error(
        `Invitation ${invitationId}: response email requested for a ${inv.status} invitation`,
      );
      return;
    }
    if (!inv.inviter?.email || inv.inviter.deleted_at) return;

    const { data: responder } = responderId
      ? await supabaseAdmin
          .from("users")
          .select("...players!user_id(first_name, last_name)")
          .eq("id", responderId)
          .maybeSingle()
      : { data: null };

    await sendInvitationResponseEmail(
      inv.inviter.email,
      {
        recipientName: inv.inviter.first_name?.trim() ?? "",
        inviteeName: personName(responder) ?? inv.email,
        inviteeEmail: inv.email,
        organizationName: inv.organizations?.name ?? "",
        orgId: inv.organization_id,
        role: (inv.roles?.name ?? "admin") as MemberInvitationRole,
        accepted: inv.status === "accepted",
      },
      recipientLocale(inv.inviter.locale),
    );
  } catch (err) {
    console.error(
      `Invitation ${invitationId}: response email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}

export async function notifyPricingPlanChanged(
  orgId: string,
  plan: PricingPlan,
): Promise<void> {
  try {
    const [staff, terms] = await Promise.all([
      supabaseAdmin
        .from("organization_staff")
        .select(
          "user:users!inner(email, locale, ...players!user_id(first_name)), roles!inner(name), organization:organizations!inner(name)",
        )
        .eq("organization_id", orgId)
        .in("roles.name", ["owner", "admin"])
        .is("user.deleted_at", null),
      loadCommissionTerms(plan),
    ]);
    if (staff.error) throw new Error(staff.error.message);

    const recipients = new Map<string, EmailRecipient>();
    for (const m of staff.data) {
      addRecipient(
        recipients,
        m.user.email,
        m.user.first_name?.trim(),
        m.user.locale,
      );
    }
    await sendToAll(
      recipients,
      (r) =>
        sendPricingPlanChangedEmail(
          r.email,
          {
            recipientName: r.name,
            organizationName: staff.data[0].organization.name,
            orgId,
            plan,
            terms,
          },
          r.locale,
        ),
      `pricing plan change email(s) for organization ${orgId}`,
    );
  } catch (err) {
    console.error(
      `Organization ${orgId}: pricing plan change email failed`,
      err instanceof Error ? err.message : err,
    );
  }
}
