import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import type { Json } from "@/services/supabase/database";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, type ErrorKey } from "@/i18n/api-locale";
import {
  prizeCategoriesFromInput,
  type PrizeCategoryInput,
} from "@/lib/tournaments/prizes";

const INVALID_PRIZE_CODES = new Set(["23514", "23505", "22023", "22P02"]);
const INVALID_PRIZE_MESSAGE = /tournament_prize|^INVALID_PRIZES/;

const PRIZE_CONFLICTS: readonly (readonly [string, ErrorKey])[] = [
  ["PRIZES_FROZEN", "prizesFrozen"],
  ["PRIZES_REDUCED", "prizesOnlyImprove"],
];

function invalidPrizesResponse(): NextResponse {
  return NextResponse.json(
    {
      error: { code: "VALIDATION_ERROR", message: errorText("invalidPrizes") },
    },
    { status: 400 },
  );
}

export function parsePrizes(
  raw: unknown,
):
  | { ok: true; categories: PrizeCategoryInput[] }
  | { ok: false; response: NextResponse } {
  const parsed = prizeCategoriesFromInput(raw);
  if (!parsed.ok) return { ok: false, response: invalidPrizesResponse() };
  return { ok: true, categories: parsed.categories };
}

export function prizesErrorResponse(error: {
  message?: string;
}): NextResponse | null {
  const conflict = PRIZE_CONFLICTS.find(([code]) =>
    error.message?.startsWith(code),
  );
  if (conflict) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText(conflict[1]),
          details: ["prizes"],
        },
      },
      { status: 409 },
    );
  }
  if (INVALID_PRIZE_MESSAGE.test(error.message ?? "")) {
    return invalidPrizesResponse();
  }
  return null;
}

export async function replacePrizes(
  tournamentId: string,
  userId: string,
  categories: readonly PrizeCategoryInput[],
  context: string,
): Promise<NextResponse | null> {
  const { error } = await supabaseAdmin.rpc("replace_tournament_prizes", {
    p_tournament_id: tournamentId,
    p_user_id: userId,
    p_categories: categories as unknown as Json,
  });
  if (!error) return null;

  const refused = prizesErrorResponse(error);
  if (refused) return refused;
  if (error.code && INVALID_PRIZE_CODES.has(error.code)) {
    return invalidPrizesResponse();
  }
  return internalErrorResponse(context, error);
}
