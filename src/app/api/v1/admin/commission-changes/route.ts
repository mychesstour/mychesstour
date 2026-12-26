import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "@/services/supabase/audit-context";
import { afterResponse } from "@/lib/http/after-response";
import { notifyCommissionChange } from "@/services/commission/notify";
import { scheduleCommissionChange } from "@/services/commission/schedule";
import {
  effectiveInstant,
  isCalendarDate,
  parseRate,
  parseRinggitToCents,
  todayInMalaysia,
} from "@/lib/commission/rate";
import { isPricingPlan } from "@/lib/reference/pricing-plan";
import { MIN_PAID_FEE_CENTS } from "@/lib/tournaments/entry-fees";
import { formatRinggit } from "@/services/payouts/format";
import { commissionErrorResponse, fail, requirePlatformAdmin } from "./respond";

export const runtime = "nodejs";

const CONTEXT = "POST /api/v1/admin/commission-changes";

async function handlePost(request: NextRequest): Promise<NextResponse> {
  const admin = await requirePlatformAdmin(
    CONTEXT,
    "platform.commission.schedule",
  );
  if (admin.response) return admin.response;

  let body: {
    plan?: unknown;
    rate?: unknown;
    minimum?: unknown;
    effective_date?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return fail(400, "VALIDATION_ERROR", "Invalid request body");
  }

  const plan = body?.plan;
  if (!isPricingPlan(plan)) {
    return fail(400, "VALIDATION_ERROR", "Choose a pricing plan.");
  }
  const rate = parseRate(body?.rate);
  if (rate === null) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "The rate must be from 0 to 99.99, with at most 2 decimal places.",
    );
  }
  const minCents = parseRinggitToCents(body?.minimum);
  if (minCents === null) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "The minimum must be an amount in RM, with at most 2 decimal places.",
    );
  }
  if (minCents > MIN_PAID_FEE_CENTS) {
    return fail(
      400,
      "VALIDATION_ERROR",
      `The minimum can't be more than ${formatRinggit(MIN_PAID_FEE_CENTS)}, the lowest a paid entry can cost.`,
    );
  }
  const date = body?.effective_date;
  if (!isCalendarDate(date)) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "The effective date must be a date (YYYY-MM-DD).",
    );
  }
  if (date < todayInMalaysia()) {
    return fail(
      400,
      "VALIDATION_ERROR",
      "The effective date can't be in the past.",
    );
  }

  const result = await scheduleCommissionChange({
    plan,
    rate,
    minCents,
    effectiveAt: effectiveInstant(date),
    adminId: admin.adminId,
  });
  if (result.error) {
    return commissionErrorResponse(
      result.error,
      `${CONTEXT}: schedule_commission_change failed`,
    );
  }

  const change = result.data;
  afterResponse(() => notifyCommissionChange(change, "scheduled"));

  return NextResponse.json({ data: result.data }, { status: 201 });
}

export const POST = withAuditContext("admin.commission.schedule", handlePost);
