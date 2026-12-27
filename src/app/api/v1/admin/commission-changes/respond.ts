import { NextResponse } from "next/server";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { earliestIncreaseDate } from "@/lib/commission/rate";
import { MIN_PAID_FEE_CENTS } from "@/lib/tournaments/entry-fees";
import { formatRinggit } from "@/services/payouts/format";
import type { CommissionChangeError } from "@/services/commission/schedule";

export function fail(
  status: number,
  code: string,
  message: string,
): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function requirePlatformAdmin(
  context: string,
  permission: string,
): Promise<
  | { adminId: string; response: null }
  | { adminId: null; response: NextResponse }
> {
  const claims = await getAuthClaims();
  if (!claims) {
    return {
      adminId: null,
      response: fail(401, "UNAUTHORIZED", "Authentication required"),
    };
  }
  const supabase = await createClient();
  const { data: isAdmin, error } = await supabase.rpc("has_global_permission", {
    p_permission: permission,
  });
  if (error) {
    return {
      adminId: null,
      response: internalErrorResponse(
        `${context}: permission check failed`,
        error,
      ),
    };
  }
  if (!isAdmin) {
    return {
      adminId: null,
      response: fail(403, "FORBIDDEN", "Admin access required"),
    };
  }
  return { adminId: claims.id, response: null };
}

export function commissionErrorResponse(
  error: CommissionChangeError,
  context: string,
): NextResponse {
  switch (error.kind) {
    case "forbidden":
      return fail(403, "FORBIDDEN", "Admin access required");
    case "invalid_rate":
      return fail(
        400,
        "VALIDATION_ERROR",
        `Choose a plan, a rate from 0 to 99.99 with at most 2 decimal places, and a minimum from RM 0 to ${formatRinggit(MIN_PAID_FEE_CENTS)}.`,
      );
    case "pending":
      return fail(
        409,
        "CHANGE_PENDING",
        "A change to this plan is already scheduled. Only one change per plan can be pending at a time, so cancel it first.",
      );
    case "unchanged":
      return fail(
        409,
        "RATE_UNCHANGED",
        "That is already this plan's rate and minimum.",
      );
    case "too_soon":
      return fail(
        409,
        "INCREASE_TOO_SOON",
        `An increase (a higher rate or minimum) needs 30 days' notice. The earliest date it can take effect is ${formatCalendarDate(earliestIncreaseDate())}.`,
      );
    case "not_found":
      return fail(404, "NOT_FOUND", "Commission change not found");
    case "already_cancelled":
      return fail(
        409,
        "ALREADY_CANCELLED",
        "This change has already been cancelled.",
      );
    case "in_effect":
      return fail(
        409,
        "IN_EFFECT",
        "This change has already taken effect, so it can't be cancelled. Schedule a new change instead.",
      );
    default:
      return internalErrorResponse(context, error);
  }
}
