import { createClient } from "@/services/supabase/server";
import {
  getAuthClaims,
  hasOrgPermission,
} from "@/services/supabase/permission";
import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuthorizeOk = { ok: true; userId: string };
type AuthorizeErr = { ok: false; response: NextResponse };

/**
 * Shared gate for organizer tournament-management actions: validates the ids,
 * the session, that the org exists and is approved, and that the caller holds
 * `permission` in it. Mirrors the inline checks in the sibling publish/PATCH
 * routes but returns a typed result so callers can proceed once authorized.
 *
 * `action` phrases the 403 message (e.g. "close registration") and labels the
 * log line of an unexpected failure.
 */
export async function authorizeTournamentManager(
  orgId: string,
  id: string,
  permission: string,
  action: string,
): Promise<AuthorizeOk | AuthorizeErr> {
  const err = (
    code: string,
    message: string,
    status: number,
  ): AuthorizeErr => ({
    ok: false,
    response: NextResponse.json({ error: { code, message } }, { status }),
  });

  if (!UUID_RE.test(orgId)) {
    return err("VALIDATION_ERROR", errorText("invalidOrgId"), 400);
  }
  if (!UUID_RE.test(id)) {
    return err("VALIDATION_ERROR", errorText("invalidTournamentId"), 400);
  }

  const claims = await getAuthClaims();
  if (!claims) {
    return err("UNAUTHORIZED", errorText("authRequired"), 401);
  }

  const supabase = await createClient();
  const { data: org, error: orgError } = await supabase
    .from("organizations")
    .select("id, approved_at")
    .eq("id", orgId)
    .is("deleted_at", null)
    .single();

  if (orgError) {
    if (orgError.code === "PGRST116") {
      return err("NOT_FOUND", errorText("orgNotFound"), 404);
    }
    return {
      ok: false,
      response: internalErrorResponse(
        `Tournament ${action}: failed to load organization ${orgId}`,
        orgError,
      ),
    };
  }

  if (org.approved_at === null) {
    return err("FORBIDDEN", errorText("orgNotApproved"), 403);
  }

  if (!(await hasOrgPermission(orgId, permission))) {
    return err("FORBIDDEN", `Permission required to ${action}`, 403);
  }

  return { ok: true, userId: claims.id };
}
