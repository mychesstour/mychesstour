import { NextResponse } from "next/server";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { formatCalendarDate } from "@/lib/tournaments/datetime";
import { earliestIncreaseDate } from "@/lib/commission/rate";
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
    p_user_id: claims.id,
    p_permission: "platform.manage",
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
        "The rate must be between 0 and 100, with at most 2 decimal places.",
      );
    case "pending":
      return fail(
        409,
        "CHANGE_PENDING",
        "A change is already scheduled. Only one change can be pending at a time, so cancel it first.",
      );
    case "unchanged":
      return fail(
        409,
        "RATE_UNCHANGED",
        "That is already the commission rate.",
      );
    case "too_soon":
      return fail(
        409,
        "INCREASE_TOO_SOON",
        `An increase needs 28 days' notice. The earliest date it can take effect is ${formatCalendarDate(earliestIncreaseDate())}.`,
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
