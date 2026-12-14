import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  getAppPlayerId,
  getAuthClaims,
} from "@/services/supabase/permission";
import { bankNameForSwift } from "@/lib/reference/malaysian-banks";
import { validateBankAccountRequest } from "@/app/api/v1/organizations/[orgId]/bank-account/validators";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { sendAwardsAwaitingBank } from "@/services/prizes/execute";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

// The player's prize destination (player_bank_accounts, #523). Freely editable
// (bank accounts change), but never updated in place: set_player_bank_account
// supersedes the active row, so a change always goes back to `pending` and is
// re-verified with CHIP Send before a prize is sent to it.
//
// Same request shape as the organization payout destination: a SWIFT code
// chosen from the list (the server derives the bank's display name from it), the
// holder and the account number. Sending all three as null clears the details.
//
// Bank details are held only with the player's separate financial-data consent
// (#451). The client records it first (POST /api/v1/profile/consents, from the
// checkbox on the form) and set_player_bank_account refuses a save without it,
// which comes back here as 409 CONSENT_REQUIRED. Clearing the details is how a
// player withdraws that consent; the RPC records the withdrawal itself.
//
// NEVER RETURNS THE FULL ACCOUNT NUMBER: the RPC answers with the last 4 digits.
async function handlePatch(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();

  const playerId = claims ? await getAppPlayerId() : null;
  if (!claims || !playerId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }

  const clearing =
    body !== null &&
    typeof body === "object" &&
    body.bank_code === null &&
    body.account_holder === null &&
    body.account_number === null;

  let details: {
    bank_code: string | null;
    bank_name: string | null;
    account_holder: string | null;
    account_number: string | null;
  };

  if (clearing) {
    details = {
      bank_code: null,
      bank_name: null,
      account_holder: null,
      account_number: null,
    };
  } else {
    const validated = validateBankAccountRequest(body);
    if ("error" in validated) return validated.error;
    details = {
      ...validated.data,
      // The validator only accepts codes on the list, so this always resolves.
      bank_name: bankNameForSwift(validated.data.bank_code) ?? null,
    };
  }

  const { data, error } = await supabaseAdmin.rpc("set_player_bank_account", {
    p_player_id: playerId,
    p_bank_code: details.bank_code,
    p_bank_name: details.bank_name,
    p_account_holder: details.account_holder,
    p_account_number: details.account_number,
  });

  if (error) {
    if (error.code === "P0002") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("userNotFound") } },
        { status: 404 },
      );
    }
    if (error.code === "P0001" && error.message?.startsWith("MINOR_DEPENDENT")) {
      return NextResponse.json(
        {
          error: {
            code: "MINOR_DEPENDENT",
            message:
              errorText("minorPrizesToGuardian"),
          },
        },
        { status: 409 },
      );
    }
    if (error.code === "P0001" && error.message?.startsWith("CONSENT_REQUIRED")) {
      return NextResponse.json(
        {
          error: {
            code: "CONSENT_REQUIRED",
            message:
              errorText("bankConsentSelf"),
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/profile/banking: set_player_bank_account failed",
      error,
    );
  }

  // Already masked by the RPC. A cleared account comes back with id null.
  const result = data as { id: string | null; status?: string } & Record<string, unknown>;

  // A winner fixing or adding their details: any approved prize waiting on them
  // is registered with CHIP and sent now, after the response, rather than on the
  // next daily run. With nothing waiting this is one query and no CHIP call.
  if (result.id !== null && result.status !== "rejected") {
    afterResponse(() => sendAwardsAwaitingBank(playerId));
  }
  return NextResponse.json(
    { data: result.id === null ? null : result },
    { status: 200 },
  );
}

export const PATCH = withRequestLocale(withAuditContext("profile.banking.set", handlePatch));
