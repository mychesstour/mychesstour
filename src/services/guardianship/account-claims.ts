import type { Locale } from "@/i18n/locales";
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

export function accountClaimUrl(token: string, locale: Locale): string {
  return pageUrl(`/claim/${token}`, locale);
}

export function emailTakenMessage(): string {
  return errorText("claimEmailTaken", { email: SUPPORT_EMAIL });
}

export type AccountClaimState = "pending" | "expired" | "accepted" | "closed";

export interface AccountClaimView {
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
    .from("account_claims")
    .select(
      `status, email, expires_at, guardian_user_id, dependent_player_id,
       dependent:player_profiles!dependent_player_id(first_name, last_name, user_id),
       guardian:users!guardian_user_id(player:player_profiles!user_id(first_name, last_name))`,
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw new Error(`account claim lookup failed: ${error.message}`);
  if (!data) return null;
  const row = data;

  let state: AccountClaimState =
    row.status === "accepted"
      ? "accepted"
      : row.status === "cancelled"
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
    message.includes("uq_account_claims_one_pending")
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
    message.includes("CLAIM_EMAIL_MISMATCH") ||
    message.includes("CLAIM_EMAIL_UNVERIFIED")
  ) {
    return respond("CLAIM_CLOSED", errorText("claimLinkUsed"), 410);
  }
  return internalErrorResponse(
    `Account claims: unexpected error ${action}`,
    error,
  );
}
