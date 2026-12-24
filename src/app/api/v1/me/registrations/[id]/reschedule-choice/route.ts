import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale, type ErrorKey } from "@/i18n/api-locale";
import { parseSentinel } from "@/services/payouts/format";
import { isRescheduleChoice } from "@/lib/tournaments/reschedule";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";

const CONTEXT = "POST /api/v1/me/registrations/[id]/reschedule-choice";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CLOSED_KEYS: Record<string, ErrorKey> = {
  deadline_passed: "rescheduleChoiceClosed",
  already_refunded: "rescheduleChoiceRefunded",
  tournament_cancelled: "rescheduleChoiceCancelled",
  registration_not_confirmed: "rescheduleChoiceNotConfirmed",
  nothing_to_refund: "rescheduleChoiceFree",
  charged_back: "rescheduleChoiceChargedBack",
};

function failure(code: string, key: ErrorKey, status: number) {
  return NextResponse.json(
    { error: { code, message: errorText(key) } },
    { status },
  );
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const claims = await getAuthClaims();
  if (!claims) return failure("UNAUTHORIZED", "authRequired", 401);

  if (!UUID_RE.test(id)) {
    return failure("NOT_FOUND", "rescheduleChoiceNotFound", 404);
  }

  let body: { choice?: unknown };
  try {
    body = await request.json();
  } catch {
    return failure("VALIDATION_ERROR", "invalidJson", 400);
  }
  if (!isRescheduleChoice(body.choice)) {
    return failure("VALIDATION_ERROR", "rescheduleChoiceInvalid", 400);
  }
  const choice = body.choice;

  const { data: registration, error: regError } = await supabaseAdmin
    .from("registrations")
    .select("player_id, tournament:tournaments!inner(slug)")
    .eq("id", id)
    .maybeSingle();
  if (regError)
    return internalErrorResponse(`${CONTEXT}: registration`, regError);
  if (!registration?.player_id) {
    return failure("NOT_FOUND", "rescheduleChoiceNotFound", 404);
  }

  const supabase = await createClient();
  const { data: allowed, error: actError } = await supabase.rpc("can_act_for", {
    p_player_id: registration.player_id,
  });
  if (actError)
    return internalErrorResponse(`${CONTEXT}: can_act_for`, actError);
  if (allowed !== true) {
    return failure("NOT_FOUND", "rescheduleChoiceNotFound", 404);
  }

  const { data, error } = await supabaseAdmin.rpc("choose_reschedule_option", {
    p_registration_id: id,
    p_actor_id: claims.id,
    p_choice: choice,
  });

  if (error) {
    if (error.code === "P0002") {
      return failure("NOT_FOUND", "rescheduleChoiceNotFound", 404);
    }
    if (
      error.code === "P0001" &&
      error.message === "RESCHEDULE_CHOICE_FORBIDDEN"
    ) {
      return failure("NOT_FOUND", "rescheduleChoiceNotFound", 404);
    }
    const sentinel = parseSentinel(error.message);
    if (
      error.code === "P0001" &&
      sentinel?.sentinel === "RESCHEDULE_CHOICE_CLOSED"
    ) {
      return failure(
        "CONFLICT",
        CLOSED_KEYS[sentinel.detail] ?? "rescheduleChoiceClosed",
        409,
      );
    }
    return internalErrorResponse(`${CONTEXT}: choose`, error);
  }

  if (choice === "refund") {
    revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
    const slug = registration.tournament?.slug;
    if (slug) revalidateTag(tournamentTag(slug), PURGE_PROFILE);
  }

  return NextResponse.json({ data }, { status: 200 });
}

export const POST = withRequestLocale(
  withAuditContext("registration.reschedule-choice", handlePost),
);
