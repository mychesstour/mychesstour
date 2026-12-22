import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import {
  INVITATION_TOKEN_RE,
  hashInvitationToken,
} from "@/services/organizations/invitations";
import { pageUrl } from "@/i18n/urls";
import { errorText } from "@/i18n/api-locale";
import type { Locale } from "@/i18n/locales";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { recordOwnTermsAcceptance } from "@/services/legal/terms-acceptance";
import type { DependentView } from "@/services/guardianship/dependents";

export function accountClaimUrl(token: string, locale: Locale): string {
  return pageUrl(`/claim/${token}`, locale);
}

export function emailTakenMessage(): string {
  return errorText("claimEmailTaken", { email: SUPPORT_EMAIL });
}

export type AccountClaimState = "pending" | "expired" | "accepted" | "closed";

export interface AccountClaimView {
  id: number;
  dependentPlayerId: string;
  tokenHash: string;
  state: AccountClaimState;
  email: string;
  expiresAt: string;
  playerFirstName: string;
  playerLastName: string;
  guardianName: string;
}

type Person = { first_name: string | null; last_name: string | null } | null;

function nameOf(account: { player: Person } | null): string {
  return (
    [account?.player?.first_name, account?.player?.last_name]
      .filter(Boolean)
      .join(" ") || "Your guardian"
  );
}

export async function getAccountClaimByToken(
  token: string,
  now: Date = new Date(),
): Promise<AccountClaimView | null> {
  if (!INVITATION_TOKEN_RE.test(token)) return null;
  const tokenHash = hashInvitationToken(token);

  const { data, error } = await supabaseAdmin
    .from("account_handover")
    .select(
      `id, status, email:target_email, expires_at, guardian_user_id, dependent_player_id,
       dependent:players!dependent_player_id(first_name, last_name, user_id),
       guardian:users!guardian_user_id(player:players!user_id(first_name, last_name))`,
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new Error(`account claim lookup failed: ${error.message}`);
  if (!data) return null;
  const row = data;

  let state: AccountClaimState =
    row.status === "accepted"
      ? "accepted"
      : row.status !== "pending"
        ? "closed"
        : new Date(row.expires_at) <= now
          ? "expired"
          : "pending";

  if (state === "pending") {
    const { data: guardianship, error: gError } = await supabaseAdmin
      .from("guardianships")
      .select("id")
      .eq("guardian_user_id", row.guardian_user_id)
      .eq("dependent_player_id", row.dependent_player_id)
      .eq("status", "active")
      .maybeSingle();
    if (gError) {
      throw new Error(
        `account claim guardianship lookup failed: ${gError.message}`,
      );
    }
    if (!guardianship || !row.dependent || row.dependent.user_id !== null) {
      state = "closed";
    }
  }

  return {
    id: row.id,
    dependentPlayerId: row.dependent_player_id,
    tokenHash,
    state,
    email: row.email,
    expiresAt: row.expires_at,
    playerFirstName: row.dependent?.first_name ?? "",
    playerLastName: row.dependent?.last_name ?? "",
    guardianName: nameOf(row.guardian),
  };
}

export function accountClaimErrorResponse(
  error: { code?: string; message?: string },
  action: string,
): NextResponse {
  const message = error.message ?? "";
  const respond = (code: string, text: string, status: number) =>
    NextResponse.json({ error: { code, message: text } }, { status });

  if (
    error.code === "23505" &&
    (message.includes("uq_account_handover_one_pending") ||
      message.includes("uq_account_handover_pending_target_email"))
  ) {
    return respond("CLAIM_IN_PROGRESS", errorText("claimInProgress"), 409);
  }
  if (message.includes("DEPENDENT_NOT_FOUND")) {
    return respond("NOT_FOUND", errorText("dependentNotFound"), 404);
  }
  if (message.includes("EMAIL_TAKEN")) {
    return respond("EMAIL_TAKEN", emailTakenMessage(), 409);
  }
  if (message.includes("UNDER_18")) {
    return respond("UNDER_18", errorText("claimMustBeAdult"), 422);
  }
  if (message.includes("CLAIM_NOT_ALLOWED")) {
    return respond(
      "CLAIM_NOT_ALLOWED",
      errorText("claimAlreadyOwnAccount"),
      422,
    );
  }
  if (message.includes("INVALID_EMAIL")) {
    return respond("VALIDATION_ERROR", errorText("validEmail"), 400);
  }
  if (
    message.includes("CLAIM_INVALID") ||
    message.includes("CLAIM_EMAIL_MISMATCH")
  ) {
    return respond("CLAIM_CLOSED", errorText("claimLinkUsed"), 410);
  }
  return internalErrorResponse(
    `Account claims: unexpected error ${action}`,
    error,
  );
}

export type HandoverError = { code?: string; message: string };
type HandoverResult<T> =
  | { data: T; error: null }
  | { data: null; error: HandoverError };

const HANDOVER_TTL_MS = 72 * 60 * 60 * 1000;

function fail<T>(message: string): HandoverResult<T> {
  return { data: null, error: { message } };
}

export async function startAccountHandover(input: {
  guardianId: string;
  dependent: DependentView;
  email: string;
  tokenHash: string;
  now?: Date;
}): Promise<HandoverResult<{ email: string; expires_at: string }>> {
  const { guardianId, dependent, email, tokenHash } = input;
  const now = input.now ?? new Date();
  if (dependent.has_account) {
    return fail("CLAIM_NOT_ALLOWED: the player already has an account");
  }
  if (!dependent.date_of_birth || isUnderAdultAge(dependent.date_of_birth)) {
    return fail("UNDER_18: a player must be 18 or over to hold an account");
  }

  const { data: registered, error: lookupError } = await supabaseAdmin.rpc(
    "email_registered",
    { p_email: email },
  );
  if (lookupError) return { data: null, error: lookupError };
  if (registered === true) {
    return fail("EMAIL_TAKEN: an account already uses this email");
  }

  const { error: revokeError } = await supabaseAdmin
    .from("account_handover")
    .update({ status: "revoked", revoked_at: now.toISOString() })
    .eq("dependent_player_id", dependent.id)
    .eq("status", "pending");
  if (revokeError) return { data: null, error: revokeError };

  const { data, error } = await supabaseAdmin
    .from("account_handover")
    .insert({
      dependent_player_id: dependent.id,
      guardian_user_id: guardianId,
      target_email: email,
      token_hash: tokenHash,
      sent_at: now.toISOString(),
      expires_at: new Date(now.getTime() + HANDOVER_TTL_MS).toISOString(),
    })
    .select("email:target_email, expires_at")
    .single();
  if (error) return { data: null, error };
  return { data, error: null };
}

export async function cancelAccountHandover(
  dependentPlayerId: string,
  now: Date = new Date(),
): Promise<HandoverResult<boolean>> {
  const { data, error } = await supabaseAdmin
    .from("account_handover")
    .update({ status: "revoked", revoked_at: now.toISOString() })
    .eq("dependent_player_id", dependentPlayerId)
    .eq("status", "pending")
    .select("id");
  if (error) return { data: null, error };
  return { data: (data ?? []).length > 0, error: null };
}

type Undo = () => PromiseLike<unknown>;

async function undoAll(undos: Undo[]): Promise<void> {
  for (const undo of [...undos].reverse()) {
    try {
      await undo();
    } catch (err) {
      console.error("Account handover: undo step failed", err);
    }
  }
}

export async function completeAccountHandover(input: {
  claim: AccountClaimView;
  password: string;
  locale: Locale;
  now?: Date;
}): Promise<HandoverResult<{ userId: string }>> {
  const { claim, password, locale } = input;
  const now = (input.now ?? new Date()).toISOString();

  const { data: details, error: detailsError } = await supabaseAdmin
    .from("player_details")
    .select("date_of_birth, contact_email")
    .eq("player_id", claim.dependentPlayerId)
    .single();
  if (detailsError) return { data: null, error: detailsError };
  if (!details.date_of_birth || isUnderAdultAge(details.date_of_birth)) {
    return fail("UNDER_18: a player must be 18 or over to hold an account");
  }

  const { data: created, error: authError } =
    await supabaseAdmin.auth.admin.createUser({
      email: claim.email,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: claim.playerFirstName,
        last_name: claim.playerLastName,
        date_of_birth: details.date_of_birth,
        locale,
      },
    });
  if (authError || !created.user) {
    return {
      data: null,
      error: authError ?? { message: "Auth returned no user" },
    };
  }
  const userId = created.user.id;
  const undos: Undo[] = [() => supabaseAdmin.auth.admin.deleteUser(userId)];

  const steps: Array<() => Promise<HandoverError | null>> = [
    async () => {
      const { error } = await supabaseAdmin
        .from("users")
        .update({ verified_at: now })
        .eq("id", userId);
      return error;
    },
    async () => {
      const { error } = await supabaseAdmin
        .from("players")
        .delete()
        .eq("user_id", userId);
      return error;
    },
    async () => {
      const { data, error } = await supabaseAdmin
        .from("players")
        .update({ user_id: userId })
        .eq("id", claim.dependentPlayerId)
        .is("user_id", null)
        .select("id");
      if (error) return error;
      if (!data?.length)
        return { message: "CLAIM_INVALID: the record already has an account" };
      undos.push(() =>
        supabaseAdmin
          .from("players")
          .update({ user_id: null })
          .eq("id", claim.dependentPlayerId),
      );
      return null;
    },
    async () => {
      if (details.contact_email === null) return null;
      const { error } = await supabaseAdmin
        .from("player_details")
        .update({ contact_email: null })
        .eq("player_id", claim.dependentPlayerId);
      if (error) return error;
      undos.push(() =>
        supabaseAdmin
          .from("player_details")
          .update({ contact_email: details.contact_email })
          .eq("player_id", claim.dependentPlayerId),
      );
      return null;
    },
    async () => {
      const { data, error } = await supabaseAdmin
        .from("guardianships")
        .update({ status: "claimed" })
        .eq("dependent_player_id", claim.dependentPlayerId)
        .eq("status", "active")
        .select("id");
      if (error) return error;
      const ids = (data ?? []).map((row) => row.id);
      if (ids.length > 0) {
        undos.push(() =>
          supabaseAdmin
            .from("guardianships")
            .update({ status: "active" })
            .in("id", ids),
        );
      }
      return null;
    },
    async () => {
      const { data, error } = await supabaseAdmin
        .from("account_handover")
        .update({ status: "accepted", responded_at: now, auth_user_id: userId })
        .eq("id", claim.id)
        .eq("status", "pending")
        .select("id");
      if (error) return error;
      if (!data?.length)
        return { message: "CLAIM_INVALID: this handover is no longer pending" };
      undos.push(() =>
        supabaseAdmin
          .from("account_handover")
          .update({ status: "pending", responded_at: null, auth_user_id: null })
          .eq("id", claim.id),
      );
      return null;
    },
    () => recordOwnTermsAcceptance(userId),
  ];

  for (const step of steps) {
    const error = await step();
    if (error) {
      await undoAll(undos);
      return { data: null, error };
    }
  }
  return { data: { userId }, error: null };
}
