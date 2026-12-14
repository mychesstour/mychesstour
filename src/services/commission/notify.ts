import { supabaseAdmin } from "@/services/supabase/admin";
import {
  sendCommissionChangeEmail,
  type CommissionChangeEmailKind,
} from "@/services/email/email";
import {
  addRecipient,
  sendToAll,
  type EmailRecipient,
} from "@/services/email/recipients";
import type { CommissionChange } from "@/services/commission/schedule";

const NOTIFY_ROLES = ["owner", "admin"];

export async function loadOrganizerRecipients(): Promise<
  Map<string, EmailRecipient>
> {
  const { data, error } = await supabaseAdmin
    .from("organization_memberships")
    .select(
      "user:users!inner(email, locale, ...player_profiles!user_id(first_name)), roles!inner(name), organization:organizations!inner(id)",
    )
    .in("roles.name", NOTIFY_ROLES)
    .eq("organization.approval_status", "approved")
    .is("organization.deleted_at", null)
    .is("user.deleted_at", null);
  if (error) {
    throw new Error(`Loading the organizers to email failed: ${error.message}`);
  }

  const recipients = new Map<string, EmailRecipient>();
  for (const m of data ?? []) {
    addRecipient(
      recipients,
      m.user?.email,
      m.user?.first_name?.trim() || null,
      m.user?.locale,
    );
  }
  return recipients;
}

async function rateBefore(change: CommissionChange): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("commission_rates")
    .select("rate")
    .neq("id", change.id)
    .is("cancelled_at", null)
    .lt("created_at", change.created_at)
    .lte("effective_at", change.effective_at)
    .order("effective_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(
      `Loading the rate before commission change ${change.id} failed: ${error.message}`,
    );
  }
  return data ? data.rate : change.rate;
}

export async function notifyCommissionChange(
  change: CommissionChange,
  kind: CommissionChangeEmailKind,
): Promise<void> {
  const [recipients, currentRate] = await Promise.all([
    loadOrganizerRecipients(),
    rateBefore(change),
  ]);
  await sendToAll(
    recipients,
    (recipient) =>
      sendCommissionChangeEmail(
        recipient.email,
        {
          recipientName: recipient.name,
          kind,
          currentRate,
          newRate: change.rate,
          effectiveAt: change.effective_at,
        },
        recipient.locale,
      ),
    `commission change emails (${kind}, change ${change.id})`,
  );
}
