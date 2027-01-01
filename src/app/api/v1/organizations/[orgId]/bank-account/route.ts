import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import {
  hasOrgPermission,
  getAuthClaims,
} from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { bankNameForSwift } from "@/lib/reference/malaysian-banks";
import { registerOrganizationBankAccount } from "@/services/payouts/bank-account";
import { validateBankAccountRequest } from "./validators";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The organization's payout destination.
 *
 * Gated on `bank_account.read` / `.replace`, which the org `owner` holds — a
 * delegated `admin` has no business reading or redirecting where the money
 * lands. Matches the RLS policy on organization_bank_accounts, which the read
 * goes through.
 *
 * NEITHER VERB EVER RETURNS THE FULL ACCOUNT NUMBER. The last 4 digits are
 * enough for an organizer to recognise their own account, and are all that
 * GET /api/v1/profile exposes for the player equivalent.
 */
async function authorize(
  orgId: string,
  permission: string,
): Promise<{ userId: string; approved: boolean } | { error: NextResponse }> {
  if (!UUID_RE.test(orgId)) {
    return {
      error: NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("invalidOrgId"),
          },
        },
        { status: 400 },
      ),
    };
  }

  const claims = await getAuthClaims();

  if (!claims) {
    return {
      error: NextResponse.json(
        { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
        { status: 401 },
      ),
    };
  }

  const supabase = await createClient();
  const { data: org, error: orgError } = await supabase
    .from("organizations")
    .select("id, approved_at")
    .eq("id", orgId)
    .is("deleted_at", null)
    .single();

  if (orgError || !org) {
    if (orgError && orgError.code !== "PGRST116") {
      return {
        error: internalErrorResponse(
          "Org bank account: failed to load organization",
          orgError,
        ),
      };
    }
    return {
      error: NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("orgNotFound") } },
        { status: 404 },
      ),
    };
  }

  // Deliberately no approved_at check: an organization must be able to fix
  // its bank details while pending, and after a rejection, otherwise a typo at
  // application time is unrecoverable.
  const allowed = await hasOrgPermission(orgId, permission);

  if (!allowed) {
    return {
      error: NextResponse.json(
        {
          error: {
            code: "FORBIDDEN",
            message: errorText("insufficientPermissions"),
          },
        },
        { status: 403 },
      ),
    };
  }

  return {
    userId: claims.id,
    approved: org.approved_at !== null,
  };
}

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorize(orgId, "bank_account.read");
  if ("error" in auth) return auth.error;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organization_bank_accounts")
    .select(
      "bank_name, bank_code, account_holder, account_number, status, rejection_reason, checked_at, gateway_bank_holder_name",
    )
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/bank-account: error",
      error,
    );
  }

  if (!data) {
    return NextResponse.json({ data: null }, { status: 200 });
  }

  const { account_number, checked_at, ...rest } = data;

  return NextResponse.json(
    {
      data: {
        ...rest,
        verified_at: rest.status === "verified" ? checked_at : null,
        account_number_last4: account_number.slice(-4),
      },
    },
    { status: 200 },
  );
}

/**
 * Replace the payout destination.
 *
 * PUT rather than PATCH because there is nothing partial about it: the RPC
 * supersedes the active row wholesale, so a caller must send a complete set of
 * details. A save that changes nothing is a no-op and keeps any existing
 * verification (`changed: false`); anything else resets the account to
 * `pending`, which is the whole point — details that changed have not been
 * verified.
 */
async function handlePut(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

  const auth = await authorize(orgId, "bank_account.replace");
  if ("error" in auth) return auth.error;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidRequestBody"),
        },
      },
      { status: 400 },
    );
  }

  const validated = validateBankAccountRequest(rawBody);
  if ("error" in validated) return validated.error;
  const body = validated.data;

  const { data, error } = await supabaseAdmin.rpc(
    "set_organization_bank_account",
    {
      p_org_id: orgId,
      p_bank_code: body.bank_code,
      p_bank_name: bankNameForSwift(body.bank_code) ?? null,
      p_account_holder: body.account_holder,
      p_account_number: body.account_number,
      p_actor_id: auth.userId,
    },
  );

  if (error) {
    if (error.code === "P0002") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("orgNotFound") } },
        { status: 404 },
      );
    }
    // uniq_active_bank_destination — one account cannot be the active payout
    // destination for two organizations (0095_organization_bank_accounts_table.sql).
    if (error.code === "23505") {
      return NextResponse.json(
        {
          error: {
            code: "BANK_ACCOUNT_IN_USE",
            message: errorText("bankAccountInUse"),
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "PUT /api/v1/organizations/[orgId]/bank-account: error",
      error,
    );
  }

  // The RPC already returns the masked shape.
  const result = data as { id: string; status: string };

  // An APPROVED organization's account must reach the gateway now — approval
  // (admin/applications/[id]) is the only other trigger, and it has already
  // happened. Pending/rejected applicants are still registered only on approval.
  //
  // Keyed on "the active row is pending", not on `changed`: an unchanged
  // re-save of a pending row is then also the organizer's retry after a failed
  // registration. That is safe because the gateway dedupes on `reference` (our row id)
  // and registerOrganizationBankAccount skips anything not pending.
  //
  // After the response, so a slow gateway doesn't hold up the save (#555). The
  // response therefore always shows the account `pending`, even when the gateway
  // verifies it on the spot; the settings page re-reads it on its next load.
  // It never throws: a failure is logged with the bank account id and leaves
  // the row pending, and the daily payout run registers it
  // (registerPendingBankAccounts).
  if (auth.approved && result.status === "pending") {
    afterResponse(() => registerOrganizationBankAccount(result.id));
  }

  return NextResponse.json({ data: result }, { status: 200 });
}

export const PUT = withRequestLocale(
  withAuditContext("org.bank-account.set", handlePut),
);
export const GET = withRequestLocale(handleGet);
