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
import type { PricingPlan } from "@/lib/reference/pricing-plan";

const NOTIFY_ROLES = ["owner", "admin"];

export async function loadOrganizerRecipients(
  plan: PricingPlan,
): Promise<Map<string, EmailRecipient>> {
  const { data, error } = await supabaseAdmin
    .from("organization_staff")
    .select(
      "user:users!inner(email, locale, ...players!user_id(first_name)), roles!inner(name), organization:organizations!inner(id, plans:organization_pricing_plans(id, plan, created_at))",
    )
    .in("roles.name", NOTIFY_ROLES)
    .not("organization.approved_at", "is", null)
    .is("organization.deleted_at", null)
    .is("user.deleted_at", null);
  if (error) {
    throw new Error(`Loading the organizers to email failed: ${error.message}`);
  }

  const recipients = new Map<string, EmailRecipient>();
  for (const m of data ?? []) {
    if (latestPlan(m.organization?.plans ?? []) !== plan) continue;
    addRecipient(
      recipients,
      m.user?.email,
      m.user?.first_name?.trim() || null,
      m.user?.locale,
    );
  }
  return recipients;
}

function latestPlan(
  plans: { id: number; plan: PricingPlan; created_at: string }[],
): PricingPlan {
  const latest = [...plans].sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id,
  )[0];
  return latest?.plan ?? "standard";
}

async function termsBefore(
  change: CommissionChange,
): Promise<{ rate: number; min_cents: number }> {
  const { data, error } = await supabaseAdmin
    .from("commission_rates")
    .select("rate, min_cents")
    .eq("plan", change.plan)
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
  return data
    ? { rate: Number(data.rate), min_cents: data.min_cents }
    : { rate: change.rate, min_cents: change.min_cents };
}

export async function notifyCommissionChange(
  change: CommissionChange,
  kind: CommissionChangeEmailKind,
): Promise<void> {
  const [recipients, before] = await Promise.all([
    loadOrganizerRecipients(change.plan),
    termsBefore(change),
  ]);
  await sendToAll(
    recipients,
    (recipient) =>
      sendCommissionChangeEmail(
        recipient.email,
        {
          recipientName: recipient.name,
          kind,
          currentRate: before.rate,
          newRate: change.rate,
          currentMinCents: before.min_cents,
          newMinCents: change.min_cents,
          effectiveAt: change.effective_at,
        },
        recipient.locale,
      ),
    `commission change emails (${kind}, change ${change.id})`,
  );
}
