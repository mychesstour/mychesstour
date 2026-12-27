import { createClient } from "@/services/supabase/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { authorizeTournamentManager } from "../_lib/authorize";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { revalidateTag } from "next/cache";
import { registrationStatus } from "@/lib/tournaments/registration-status";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { hasDeadline } from "@/lib/tournaments/scheduled";

// Manually closes registration for a published tournament before its deadline.
// This is IRREVERSIBLE — there is no re-open action; once closed, the only way
// registration reopens is by editing the tournament back to a draft (which it
// cannot be once published). The organizer is warned of this in the UI.
async function handlePost(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const auth = await authorizeTournamentManager(
    orgId,
    id,
    "tournament.registration.close",
    "close registration",
  );
  if (!auth.ok) return auth.response;

  const supabase = await createClient();
  const { data: tournament, error: tErr } = await supabase
    .from("tournaments")
    .select("id, slug, status, registration_deadline, registration_closed_at")
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("tournamentNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/close-registration: tErr",
      tErr,
    );
  }

  if (tournament.status !== "published" || !hasDeadline(tournament)) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("onlyPublishedClosable"),
        },
      },
      { status: 409 },
    );
  }

  // registration_closed_at is the effective close time (defaulted to the
  // deadline at publish), so a non-null value no longer means "closed early".
  // Early-close is only possible while registration is still open and the close
  // time still tracks the deadline (not already moved earlier).
  const { isClosed, closedEarly } = registrationStatus(
    tournament.registration_closed_at,
    tournament.registration_deadline,
  );

  if (isClosed || closedEarly) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("registrationAlreadyClosed"),
        },
      },
      { status: 409 },
    );
  }

  const closedAt = new Date().toISOString();

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("tournaments")
    .update({ registration_closed_at: closedAt })
    .eq("id", id)
    .select("id, slug, status, registration_closed_at")
    .single();

  if (updateError) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/close-registration: updateError",
      updateError,
    );
  }

  // The public detail page's register CTA keys off registration_closed_at, so
  // bust both the list and detail caches for the new closed state to show.
  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  if (updated.slug) revalidateTag(tournamentTag(updated.slug), PURGE_PROFILE);

  return NextResponse.json({ data: updated }, { status: 200 });
}

export const POST = withRequestLocale(withAuditContext("tournament.close-registration", handlePost));
