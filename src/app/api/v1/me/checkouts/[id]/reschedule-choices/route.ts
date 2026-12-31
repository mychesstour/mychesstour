import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale, type ErrorKey } from "@/i18n/api-locale";
import { parseSentinel } from "@/services/payouts/format";
import type { PlayerChoice } from "@/services/reschedules/choices";
import { isRescheduleChoice } from "@/lib/tournaments/reschedule";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";

const CONTEXT = "POST /api/v1/me/checkouts/[id]/reschedule-choices";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CLOSED_KEYS: Record<string, ErrorKey> = {
  deadline_passed: "rescheduleChoiceClosed",
  already_answered: "rescheduleChoiceAnswered",
  tournament_cancelled: "rescheduleChoiceCancelled",
  nothing_to_refund: "rescheduleChoiceNothingToRefund",
};

interface ChoicesResult {
  tournament_id: string;
  refunded: number;
}

function readChoices(body: unknown): PlayerChoice[] | null {
  const choices = (body as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const read: PlayerChoice[] = [];
  for (const entry of choices as Partial<PlayerChoice>[]) {
    const id = entry?.registration_id;
    if (typeof id !== "string" || !UUID_RE.test(id)) return null;
    if (!isRescheduleChoice(entry.choice)) return null;
    read.push({ registration_id: id, choice: entry.choice });
  }
  return read;
}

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failure("VALIDATION_ERROR", "invalidJson", 400);
  }
  const choices = readChoices(body);
  if (!choices) {
    return failure("VALIDATION_ERROR", "rescheduleChoiceInvalid", 400);
  }

  const { data, error } = await supabaseAdmin.rpc("choose_reschedule_options", {
    p_checkout_attempt_id: id,
    p_payer_user_id: claims.id,
    p_choices: choices.map((c) => ({ ...c })),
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
    if (
      error.code === "P0001" &&
      error.message === "RESCHEDULE_CHOICE_PLAYERS_MISMATCH"
    ) {
      return failure("CONFLICT", "rescheduleChoicePlayersChanged", 409);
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

  const result = data as unknown as ChoicesResult;
  if (result.refunded > 0) {
    revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
    const supabase = await createClient();
    const { data: tournament } = await supabase
      .from("tournaments")
      .select("slug")
      .eq("id", result.tournament_id)
      .maybeSingle();
    if (tournament?.slug) {
      revalidateTag(tournamentTag(tournament.slug), PURGE_PROFILE);
    }
  }

  return NextResponse.json({ data }, { status: 200 });
}

export const POST = withRequestLocale(
  withAuditContext("checkout.reschedule-choices", handlePost),
);
