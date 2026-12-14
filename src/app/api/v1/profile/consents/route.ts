import { NextRequest, NextResponse } from "next/server";
import { getAppPlayerId, getAuthClaims } from "@/services/supabase/permission";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { currentConsent, isSensitiveDataCategory } from "@/lib/reference/legal";
import { grantSensitiveDataConsent } from "@/services/consent/sensitive-data";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

// Records the user's separate consent to the processing of their health or
// financial data (#451), from the checkbox shown beside the OKU uploader or the
// bank details form. The client calls this BEFORE uploading the card or saving
// the details: the database refuses both without a current grant.
//
// Only the category comes from the request. The version is the statement the
// server renders (legal.ts), because a version the client sends proves nothing.
//
// There is no withdrawal here on purpose. Withdrawing consent means the data
// goes too, so it happens where the data is: DELETE /api/v1/profile/oku, and
// clearing the details through PATCH /api/v1/profile/banking.
async function handlePost(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  let body: { category?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const category = body?.category;
  if (!isSensitiveDataCategory(category)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "category must be 'health' or 'financial'",
        },
      },
      { status: 400 },
    );
  }

  const playerId = await getAppPlayerId();
  if (!playerId) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("userNotFound") } },
      { status: 404 },
    );
  }

  const result = await grantSensitiveDataConsent(playerId, category);
  if (!result.ok) {
    return internalErrorResponse(
      "POST /api/v1/profile/consents: record_sensitive_data_consent failed",
      result.error,
    );
  }

  return NextResponse.json(
    {
      data: {
        category,
        version: currentConsent(category).version,
        changed: result.changed,
      },
    },
    { status: 200 },
  );
}

export const POST = withRequestLocale(
  withAuditContext("profile.consent.grant", handlePost),
);
