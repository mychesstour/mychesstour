import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { invitationErrorResponse } from "@/app/api/v1/organizations/_lib/invitation-errors";
import {
  hashInvitationToken,
  INVITATION_TOKEN_RE,
} from "@/services/organizations/invitations";
import { notifyInvitationResponded } from "@/services/organizations/notify";
import { NextRequest, NextResponse } from "next/server";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

// Answering emails the inviter, and email templates are read from disk.
export const runtime = "nodejs";

type Params = { params: Promise<{ token: string }> };

/**
 * Accepts an organization invitation as the signed-in user, who must be signed
 * in with the address it was sent to (accept_organization_invitation checks).
 * Grants the membership with the offered role. Accepting twice is not an error.
 */
async function handlePost(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { token } = await params;

  if (!INVITATION_TOKEN_RE.test(token)) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("invitationNotFound") } },
      { status: 404 },
    );
  }

  const claims = await getAuthClaims();
  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const { data, error } = await supabaseAdmin.rpc("accept_organization_invitation", {
    p_token_hash: hashInvitationToken(token),
    p_user_id: claims.id,
  });

  if (error) {
    return invitationErrorResponse(error, "accepting an invitation");
  }

  // A repeated answer (double-click, retry) changes nothing and tells no one.
  const result = data as { invitation_id: string; already_accepted?: boolean };
  if (!result.already_accepted) {
    afterResponse(() => notifyInvitationResponded(result.invitation_id, claims.id));
  }

  return NextResponse.json({ data }, { status: 200 });
}

export const POST = withRequestLocale(withAuditContext("invitation.accept", handlePost));
