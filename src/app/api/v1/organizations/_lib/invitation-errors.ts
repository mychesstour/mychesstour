import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";

/**
 * Turns an error from create_ / accept_ / decline_ / revoke_organization_invitation
 * (0110_organization_invitations_functions.sql) into the response to send.
 * Each refusal is raised with an INVITATION_* sentinel prefix and a stable SQLSTATE.
 *
 * `action` names what was being attempted, for the log of an unexpected error.
 */
export function invitationErrorResponse(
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
    return respond(
      "WRONG_ACCOUNT",
      errorText("invitationWrongEmail"),
      403,
    );
  }
  if (is("INVITATION_FORBIDDEN")) {
    return respond("FORBIDDEN", errorText("insufficientPermissions"), 403);
  }
  if (is("INVITATION_ALREADY_MEMBER")) {
    return respond(
      "CONFLICT",
      errorText("alreadyMember"),
      409,
    );
  }
  if (is("INVITATION_INVALID_ROLE")) {
    return respond(
      "VALIDATION_ERROR",
      errorText("roleMustBeAdmin"),
      400,
    );
  }
  if (is("INVITATION_EXPIRED")) {
    return respond("INVITATION_EXPIRED", errorText("invitationExpired"), 410);
  }
  if (is("INVITATION_CLOSED")) {
    return respond(
      "INVITATION_CLOSED",
      errorText("invitationClosed"),
      409,
    );
  }
  if (is("INVITATION_ORG_UNAVAILABLE")) {
    return respond(
      "FORBIDDEN",
      errorText("orgNotAcceptingMembers"),
      403,
    );
  }
  return internalErrorResponse(
    `Organization invitation: unexpected error ${action}`,
    error,
  );
}
