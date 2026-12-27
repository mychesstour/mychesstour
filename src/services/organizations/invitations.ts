import { createClient } from "@/services/supabase/server";
import type { Locale } from "@/i18n/locales";
import { createHash, randomBytes } from "crypto";
import { supabaseAdmin } from "@/services/supabase/admin";
import { loadPeople } from "@/services/profile/people";
import type { MemberInvitationRole } from "@/services/email/email";
import { pageUrl } from "@/i18n/urls";

export const INVITATION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function generateInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function invitationUrl(token: string, locale: Locale): string {
  return pageUrl(`/invitations/${token}`, locale);
}

export type InvitationState =
  | "pending"
  | "expired"
  | "accepted"
  | "declined"
  | "revoked";

export interface InvitationView {
  id: string;
  email: string;
  role: MemberInvitationRole;
  state: InvitationState;
  expiresAt: string;
  daysLeft: number;
  organization: { id: string; name: string; available: boolean };
  inviterName: string | null;
}

interface InvitationRow {
  id: string;
  email: string;
  status: "pending" | "accepted" | "declined" | "revoked";
  expires_at: string;
  roles: { name: string } | null;
  organizations: {
    id: string;
    name: string;
    approved_at: string | null;
    deleted_at: string | null;
  } | null;
  inviter: { first_name: string | null; last_name: string | null } | null;
}

export function invitationState(
  status: InvitationRow["status"],
  expiresAt: string,
  now: Date = new Date(),
): InvitationState {
  if (status === "pending" && new Date(expiresAt) <= now) return "expired";
  return status;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysUntil(expiresAt: string, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / DAY_MS));
}

export function personName(
  person: { first_name: string | null; last_name: string | null } | null,
): string | null {
  const name = [person?.first_name, person?.last_name]
    .filter((part) => part && part.trim())
    .join(" ")
    .trim();
  return name || null;
}

const INVITATION_COLUMNS =
  "id, email, status, expires_at, roles(name), organizations(id, name, approved_at, deleted_at)";

const INVITATION_VIEW_SELECT = `${INVITATION_COLUMNS},
  inviter:users!invited_by(...players!user_id(first_name, last_name))` as const;

function toInvitationView(row: InvitationRow): InvitationView | null {
  if (!row.organizations || !row.roles) return null;

  return {
    id: row.id,
    email: row.email,
    role: row.roles.name as MemberInvitationRole,
    state: invitationState(row.status, row.expires_at),
    expiresAt: row.expires_at,
    daysLeft: daysUntil(row.expires_at),
    organization: {
      id: row.organizations.id,
      name: row.organizations.name,
      available:
        row.organizations.approved_at !== null &&
        row.organizations.deleted_at === null,
    },
    inviterName: personName(row.inviter),
  };
}

export async function getInvitationByToken(
  token: string,
): Promise<InvitationView | null> {
  if (!INVITATION_TOKEN_RE.test(token)) return null;

  const { data, error } = await supabaseAdmin
    .from("organization_invitations")
    .select(INVITATION_VIEW_SELECT)
    .eq("token_hash", hashInvitationToken(token))
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load invitation: ${error.message}`);
  }
  if (!data) return null;

  return toInvitationView(data);
}

export async function listMyInvitations(): Promise<InvitationView[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organization_invitations")
    .select(`${INVITATION_COLUMNS}, invited_by`)
    .order("sent_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to load invitations: ${error.message}`);
  }

  const people = await loadPeople(
    supabase,
    data.flatMap((row) => row.invited_by ?? []),
  );
  if (!people.ok) {
    throw new Error("Failed to load the inviters", { cause: people.error });
  }

  return data
    .map(({ invited_by, ...row }) =>
      toInvitationView({
        ...row,
        inviter: people.byUserId.get(invited_by ?? "") ?? null,
      }),
    )
    .filter(
      (view): view is InvitationView =>
        view !== null && view.state === "pending" && view.organization.available,
    );
}
