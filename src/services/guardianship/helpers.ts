import { createClient } from "@/services/supabase/server";
import type { Locale } from "@/i18n/locales";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  INVITATION_TOKEN_RE,
  hashInvitationToken,
  invitationState,
  personName,
  type InvitationState,
} from "@/services/organizations/invitations";
import { loadPeople } from "@/services/profile/people";
import type { HelperRelationship } from "@/lib/guardianship/helper-relationships";
import { pageUrl } from "@/i18n/urls";
import { errorText } from "@/i18n/api-locale";

export function helperInvitationUrl(token: string, locale: Locale): string {
  return pageUrl(`/helper-invitations/${token}`, locale);
}

const HOUR_MS = 60 * 60 * 1000;

function hoursUntil(expiresAt: string, now: Date = new Date()): number {
  return Math.max(
    0,
    Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / HOUR_MS),
  );
}

type Person = { first_name: string | null; last_name: string | null } | null;

export interface HelperInvitationView {
  id: string;
  targetEmail: string;
  relationship: HelperRelationship;
  state: InvitationState;
  expiresAt: string;
  hoursLeft: number;
  playerName: string | null;
}

interface HelperInvitationRow {
  id: string;
  target_email: string;
  relationship: HelperRelationship;
  status: "pending" | "accepted" | "declined" | "revoked";
  expires_at: string;
  player: Person;
}

export async function getHelperInvitationByToken(
  token: string,
): Promise<HelperInvitationView | null> {
  if (!INVITATION_TOKEN_RE.test(token)) return null;

  const { data, error } = await supabaseAdmin
    .from("helper_invitations")
    .select(
      "id, target_email, relationship, status, expires_at, player:users!player_user_id(...players!user_id(first_name, last_name))",
    )
    .eq("token_hash", hashInvitationToken(token))
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load helper invitation: ${error.message}`);
  }
  if (!data) return null;

  const row = data as HelperInvitationRow;
  return {
    id: row.id,
    targetEmail: row.target_email,
    relationship: row.relationship,
    state: invitationState(row.status, row.expires_at),
    expiresAt: row.expires_at,
    hoursLeft: hoursUntil(row.expires_at),
    playerName: personName(row.player),
  };
}

export interface HelperView {
  guardianship_id: string;
  name: string | null;
  relationship: string;
  authorisation_method: string | null;
  created_at: string;
}

export interface PendingHelperInvitation {
  id: string;
  target_email: string;
  relationship: HelperRelationship;
  expires_at: string;
  state: "pending" | "expired";
}

export interface HelpersOverview {
  can_invite: boolean;
  acts_for_others: boolean;
  has_helper: boolean;
  helpers: HelperView[];
  invitations: PendingHelperInvitation[];
  helping: HelperView[];
}

interface GuardianshipRow {
  id: string;
  relationship: string;
  authorisation_method: string | null;
  created_at: string;
  person: (NonNullable<Person> & { user_id?: string | null }) | null;
}

function toHelperView(row: GuardianshipRow): HelperView {
  return {
    guardianship_id: row.id,
    name: personName(row.person),
    relationship: row.relationship,
    authorisation_method: row.authorisation_method,
    created_at: row.created_at,
  };
}

export async function loadHelpersOverview(
  userId: string,
  canInvite: boolean,
): Promise<
  { ok: true; data: HelpersOverview } | { ok: false; error: unknown }
> {
  const supabase = await createClient();
  const [helpersRes, invitationsRes, helpingRes] = await Promise.all([
    supabase
      .from("guardianships")
      .select(
        "id, relationship, authorisation_method, created_at, guardian_user_id, dependent:players!dependent_player_id!inner(user_id)",
      )
      .eq("dependent.user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
    supabase
      .from("helper_invitations")
      .select("id, target_email, relationship, status, expires_at")
      .eq("player_user_id", userId)
      .eq("status", "pending")
      .order("sent_at", { ascending: false }),
    supabase
      .from("guardianships")
      .select(
        "id, relationship, authorisation_method, created_at, person:players!dependent_player_id(first_name, last_name, user_id)",
      )
      .eq("guardian_user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
  ]);

  const error = helpersRes.error ?? invitationsRes.error ?? helpingRes.error;
  if (error) return { ok: false, error };

  const helperRows = helpersRes.data ?? [];
  const people = await loadPeople(
    supabase,
    helperRows.map((row) => row.guardian_user_id),
  );
  if (!people.ok) return people;

  const invitations = (
    (invitationsRes.data ?? []) as HelperInvitationRow[]
  ).map((row) => ({
    id: row.id,
    target_email: row.target_email,
    relationship: row.relationship,
    expires_at: row.expires_at,
    state:
      invitationState(row.status, row.expires_at) === "expired"
        ? ("expired" as const)
        : ("pending" as const),
  }));

  const helpingRows = helpingRes.data ?? [];
  const actsForOthers = helpingRows.length > 0;

  return {
    ok: true,
    data: {
      can_invite: canInvite && !actsForOthers,
      acts_for_others: actsForOthers,
      has_helper: helperRows.some(
        (row) => row.authorisation_method === "player_invite",
      ),
      helpers: helperRows.map((row) =>
        toHelperView({
          ...row,
          person: people.byUserId.get(row.guardian_user_id) ?? null,
        }),
      ),
      invitations,
      helping: helpingRows
        .filter((row) => row.person?.user_id != null)
        .map(toHelperView),
    },
  };
}

export function helperErrorResponse(
  error: { code?: string; message: string },
  action: string,
): NextResponse {
  const respond = (code: string, message: string, status: number) =>
    NextResponse.json({ error: { code, message } }, { status });
  const is = (sentinel: string) => error.message.startsWith(sentinel);

  if (is("INVITATION_NOT_FOUND")) {
    return respond("NOT_FOUND", errorText("invitationNotFound"), 404);
  }
  if (is("INVITATION_WRONG_ACCOUNT")) {
    return respond("WRONG_ACCOUNT", errorText("invitationWrongEmail"), 403);
  }
  if (is("INVITATION_EXPIRED")) {
    return respond("INVITATION_EXPIRED", errorText("invitationExpired"), 410);
  }
  if (is("INVITATION_CLOSED")) {
    return respond("INVITATION_CLOSED", errorText("invitationClosed"), 409);
  }
  if (is("HELPER_NOT_FOUND")) {
    return respond("NOT_FOUND", errorText("helperNotFound"), 404);
  }
  if (is("HELPER_SELF")) {
    return respond("VALIDATION_ERROR", errorText("helperSelf"), 400);
  }
  if (is("HELPER_ALREADY_ACTIVE")) {
    return respond("HELPER_ALREADY_ACTIVE", errorText("helperAlready"), 409);
  }
  if (is("PLAYER_HAS_HELPER")) {
    return respond("PLAYER_HAS_HELPER", errorText("helperOnlyOne"), 409);
  }
  if (is("HELPER_INVITE_NOT_ALLOWED")) {
    return respond("FORBIDDEN", errorText("helperInviterAdult"), 403);
  }
  if (is("HELPER_HAS_DEPENDENTS")) {
    return respond(
      "HELPER_HAS_DEPENDENTS",
      errorText("helperActorCannotHave"),
      409,
    );
  }
  if (is("GUARDIAN_HAS_HELPER")) {
    return respond("GUARDIAN_HAS_HELPER", errorText("helperHasHelper"), 409);
  }
  if (is("HELPER_NOT_ELIGIBLE")) {
    return respond("FORBIDDEN", errorText("helperMustBeAdult"), 403);
  }
  if (is("GUARDIANSHIP_LIMIT_REACHED")) {
    return respond("HELPER_LIMIT_REACHED", errorText("helperActsForMax"), 422);
  }
  if (is("INVALID_HELPER_INVITATION") || is("INVALID_EMAIL")) {
    return respond(
      "VALIDATION_ERROR",
      errorText("invitationDetailsInvalid"),
      400,
    );
  }
  return internalErrorResponse(`Helpers: unexpected error ${action}`, error);
}
