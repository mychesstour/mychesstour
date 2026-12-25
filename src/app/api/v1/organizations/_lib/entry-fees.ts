import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import type { Json } from "@/services/supabase/database";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";
import {
  entryFeesFromInput,
  type EntryFeeInput,
} from "@/lib/tournaments/entry-fees";

const INVALID_FEE_CODES = new Set(["23514", "23505", "22023", "22P02"]);
const INVALID_FEE_MESSAGE =
  /tournament_entry_fees|^(INVALID_ENTRY_FEES|STANDARD_FEE_REQUIRED|AGE_CUTOFF_REQUIRED)/;

function invalidEntryFeesResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: errorText("invalidEntryFees"),
      },
    },
    { status: 400 },
  );
}

function entryFeePeriodsResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: errorText("entryFeePeriods"),
      },
    },
    { status: 422 },
  );
}

export function parseEntryFees(
  raw: unknown,
): { ok: true; fees: EntryFeeInput[] } | { ok: false; response: NextResponse } {
  const parsed = entryFeesFromInput(raw);
  if (!parsed.ok) return { ok: false, response: invalidEntryFeesResponse() };
  return { ok: true, fees: parsed.fees };
}

export function entryFeesErrorResponse(error: {
  message?: string;
}): NextResponse | null {
  if (error.message?.startsWith("ENTRY_FEES_FROZEN")) {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("entryFeesFrozen"),
          details: ["entry_fees"],
        },
      },
      { status: 409 },
    );
  }
  if (error.message?.startsWith("ENTRY_FEE_PERIODS")) {
    return entryFeePeriodsResponse();
  }
  if (INVALID_FEE_MESSAGE.test(error.message ?? "")) {
    return invalidEntryFeesResponse();
  }
  return null;
}

export async function replaceEntryFees(
  tournamentId: string,
  userId: string,
  fees: readonly EntryFeeInput[],
  context: string,
): Promise<NextResponse | null> {
  const { error } = await supabaseAdmin.rpc("replace_tournament_entry_fees", {
    p_tournament_id: tournamentId,
    p_user_id: userId,
    p_fees: fees as unknown as Json,
  });
  if (!error) return null;

  const refused = entryFeesErrorResponse(error);
  if (refused) return refused;
  if (error.code && INVALID_FEE_CODES.has(error.code)) {
    return invalidEntryFeesResponse();
  }
  return internalErrorResponse(context, error);
}
