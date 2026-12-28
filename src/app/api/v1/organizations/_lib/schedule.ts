import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, type ErrorKey } from "@/i18n/api-locale";
import {
  MAX_SCHEDULE_ITEMS,
  parseScheduleItems,
  scheduleItemProblem,
  scheduleOverlaps,
  type ScheduleItem,
  type ScheduleItemProblem,
} from "@/lib/tournaments/schedule";
import { hasDates } from "@/lib/tournaments/scheduled";

const PROBLEM_KEYS: Record<ScheduleItemProblem, ErrorKey> = {
  title: "scheduleTitleInvalid",
  times: "scheduleTimesInvalid",
  order: "scheduleEndBeforeStart",
  outside_dates: "scheduleOutsideDates",
};

function refusal(message: string, status: number, code = "VALIDATION_ERROR") {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function parseSchedule(
  raw: unknown,
  dates: { start_date: string | null; end_date: string | null },
): { ok: true; items: ScheduleItem[] } | { ok: false; response: NextResponse } {
  const items = parseScheduleItems(raw);
  if (items === "too_many") {
    return {
      ok: false,
      response: refusal(
        errorText("scheduleTooMany", { max: MAX_SCHEDULE_ITEMS }),
        400,
      ),
    };
  }
  if (items === "invalid") {
    return {
      ok: false,
      response: refusal(errorText("invalidRequestBody"), 400),
    };
  }
  const range = hasDates(dates)
    ? { startDate: dates.start_date, endDate: dates.end_date }
    : null;
  for (const item of items) {
    const problem = range ? scheduleItemProblem(item, range) : "outside_dates";
    if (problem) {
      return {
        ok: false,
        response: refusal(
          errorText(PROBLEM_KEYS[problem], { title: item.title || "—" }),
          422,
        ),
      };
    }
  }
  const [overlap] = scheduleOverlaps(items);
  if (overlap) {
    return {
      ok: false,
      response: refusal(
        errorText("scheduleOverlap", {
          title: overlap.item.title,
          earlier: overlap.earlier.title,
        }),
        422,
      ),
    };
  }
  return { ok: true, items };
}

export function scheduleErrorResponse(error: {
  message?: string;
}): NextResponse | null {
  if (error.message?.startsWith("SCHEDULE_LOCKED")) {
    return refusal(errorText("lockOngoing"), 409, "CONFLICT");
  }
  if (error.message?.startsWith("SCHEDULE_INVALID")) {
    return refusal(errorText("scheduleInvalid"), 422);
  }
  if (error.message?.startsWith("SCHEDULE_OUTSIDE_DATES")) {
    return refusal(errorText("publishScheduleOutside"), 422);
  }
  return null;
}

export async function replaceSchedule(
  tournamentId: string,
  userId: string,
  items: ScheduleItem[],
  context: string,
): Promise<NextResponse | null> {
  const { error } = await supabaseAdmin.rpc("replace_tournament_schedule", {
    p_tournament_id: tournamentId,
    p_user_id: userId,
    p_items: items,
  });
  if (!error) return null;
  return scheduleErrorResponse(error) ?? internalErrorResponse(context, error);
}
