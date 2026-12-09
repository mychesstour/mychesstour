import { respondToOwnInvitation } from "@/app/api/v1/me/invitations/_lib/respond";
import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "@/services/supabase/audit-context";
import { withRequestLocale } from "@/i18n/api-locale";

// Answering emails the inviter, and email templates are read from disk.
export const runtime = "nodejs";

/** Decline one of the signed-in user's own invitations (see respondToOwnInvitation). */
async function handlePost(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  return respondToOwnInvitation(id, false);
}

export const POST = withRequestLocale(
  withAuditContext("invitation.decline", handlePost),
);
