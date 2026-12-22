import { supabaseAdmin } from "@/services/supabase/admin";
import {
  recipientLocale,
  type EmailRecipient,
} from "@/services/email/recipients";
import type { Locale } from "@/i18n/locales";

const NOTIFY_ROLES = ["owner", "admin"];

export async function loadOrganizationRecipients(
  organizationIds: string[],
): Promise<Map<string, EmailRecipient>> {
  const [membersRes, orgsRes] = await Promise.all([
    supabaseAdmin
      .from("organization_memberships")
      .select(
        "organization_id, user:users(email, locale, ...player_profiles!user_id(first_name)), roles!inner(name)",
      )
      .in("organization_id", organizationIds),
    supabaseAdmin
      .from("organizations")
      .select("id, name, email")
      .in("id", organizationIds),
  ]);

  if (membersRes.error) throw new Error(membersRes.error.message);
  if (orgsRes.error) {
    console.error(
      "Payout emails: failed to load organization contact addresses",
      orgsRes.error.message,
    );
  }

  const recipients = new Map<string, EmailRecipient>();
  const ownerLocale = new Map<string, Locale>();
  for (const m of membersRes.data) {
    if (!m.roles || !NOTIFY_ROLES.includes(m.roles.name)) continue;
    const locale = recipientLocale(m.user?.locale);
    if (m.roles.name === "owner" && !ownerLocale.has(m.organization_id)) {
      ownerLocale.set(m.organization_id, locale);
    }
    const email = m.user?.email;
    if (!email) continue;
    recipients.set(email.toLowerCase(), {
      email,
      name: m.user?.first_name ?? "",
      locale,
    });
  }

  for (const org of orgsRes.data ?? []) {
    if (org.email && !recipients.has(org.email.toLowerCase())) {
      recipients.set(org.email.toLowerCase(), {
        email: org.email,
        name: org.name ?? "",
        locale: ownerLocale.get(org.id) ?? recipientLocale(null),
      });
    }
  }
  return recipients;
}

export async function loadPlatformAdminRecipients(
  permission: string,
): Promise<Map<string, EmailRecipient>> {
  const { data, error } = await supabaseAdmin.rpc("list_global_permission_holders", {
    p_permission: permission,
  });
  if (error) throw new Error(error.message);

  const recipients = new Map<string, EmailRecipient>();
  for (const row of (data ?? []) as { email: string | null; first_name: string | null }[]) {
    if (!row.email) continue;
    recipients.set(row.email.toLowerCase(), {
      email: row.email,
      name: row.first_name ?? "there",
      locale: "en",
    });
  }
  return recipients;
}
