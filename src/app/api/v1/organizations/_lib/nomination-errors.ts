import { describeRecipientProblem } from "@/services/payouts/recipient-problem";
import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";

/**
 * Turns an error from nominate_payout_beneficiary / accept_payout_nomination /
 * decline_payout_nomination into
 * the response to send. The functions raise a sentinel prefix with a stable SQLSTATE;
 * guard_tournament_paid_fields raises the "locked" one with no sentinel at all.
 *
 * `action` names what was being attempted, for the log of an unexpected error.
 */
export function nominationErrorResponse(
  error: { code?: string; message: string },
  action: string,
): NextResponse {
  const respond = (code: string, message: string, status: number) =>
    NextResponse.json({ error: { code, message } }, { status });

  if (error.code === "42501") {
    return respond(
      "FORBIDDEN",
      errorText("ownerOnly"),
      403,
    );
  }
  if (error.code === "P0002") {
    return respond("NOT_FOUND", errorText("nominationNotFound"), 404);
  }
  if (error.code === "P0001") {
    if (error.message.includes("these fields are locked")) {
      return respond(
        "CONFLICT",
        errorText("beneficiaryLocked"),
        409,
      );
    }
    if (error.message.startsWith("NOMINEE_INELIGIBLE: ")) {
      return respond(
        "NOMINEE_INELIGIBLE",
        describeRecipientProblem(error.message.slice("NOMINEE_INELIGIBLE: ".length)),
        409,
      );
    }
    if (error.message.startsWith("NOMINATION_SELF")) {
      return respond("CONFLICT", errorText("cannotNominateSelf"), 409);
    }
    if (error.message.startsWith("NOMINATION_CLOSED")) {
      return respond("CONFLICT", errorText("tournamentIsCancelled"), 409);
    }
    if (error.message.startsWith("NOMINATION_ACCEPTED")) {
      return respond(
        "CONFLICT",
        errorText("nominationAccepted"),
        409,
      );
    }
    // A refusal this map doesn't know yet: still a conflict, but its text is
    // the database's, so log it rather than show it.
    console.warn(`Payout nomination: unmapped refusal ${action}`, error.message);
    return respond(
      "CONFLICT",
      errorText("nominationLocked"),
      409,
    );
  }
  return internalErrorResponse(
    `Payout nomination: unexpected error ${action}`,
    error,
  );
}
