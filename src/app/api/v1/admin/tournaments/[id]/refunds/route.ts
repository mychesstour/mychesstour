import { NextRequest, NextResponse } from "next/server";
import {
  authorizePlatformAdmin,
  errorResponse,
  UUID_RE,
} from "@/app/api/v1/admin/_lib/authorize";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { MAX_REFUND_NOTE_LENGTH } from "@/lib/refunds/part-of-fee";
import { refundPartOfFee } from "@/services/refunds/part-of-fee";
import { withAuditContext } from "@/services/supabase/audit-context";

const CONTEXT = "POST /api/v1/admin/tournaments/[id]/refunds";

function isRegistrationIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && UUID_RE.test(id))
  );
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return errorResponse("VALIDATION_ERROR", "Invalid tournament ID", 400);
  }

  const admin = await authorizePlatformAdmin(CONTEXT, "platform.refund.create");
  if (!admin.ok) return admin.response;

  let body: {
    registration_ids?: unknown;
    amount_cents?: unknown;
    note?: unknown;
  } | null;
  try {
    body = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Invalid request body", 400);
  }

  const registrationIds = body?.registration_ids;
  if (!isRegistrationIds(registrationIds)) {
    return errorResponse("VALIDATION_ERROR", "Choose who to refund.", 400);
  }
  const amountCents = body?.amount_cents;
  if (
    typeof amountCents !== "number" ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    return errorResponse(
      "VALIDATION_ERROR",
      "Enter how much to refund each player.",
      400,
    );
  }
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!note) {
    return errorResponse(
      "VALIDATION_ERROR",
      "Give a reason for the refund.",
      400,
    );
  }
  if (note.length > MAX_REFUND_NOTE_LENGTH) {
    return errorResponse(
      "VALIDATION_ERROR",
      `The reason can't be longer than ${MAX_REFUND_NOTE_LENGTH} characters.`,
      400,
    );
  }

  const result = await refundPartOfFee({
    adminId: admin.userId,
    tournamentId: id,
    registrationIds,
    amountCents,
    note,
  });
  if (!result.ok) {
    switch (result.kind) {
      case "forbidden":
        return errorResponse("FORBIDDEN", "Admin access required", 403);
      case "not_found":
        return errorResponse("NOT_FOUND", "Tournament not found", 404);
      case "refused":
        return errorResponse(result.code, result.message, 409);
      default:
        return internalErrorResponse(CONTEXT, result.error);
    }
  }

  return NextResponse.json(
    { data: { refunds: result.refunds, total_cents: result.totalCents } },
    { status: 201 },
  );
}

export const POST = withAuditContext("admin.refund.create", handlePost);
