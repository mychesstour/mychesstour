import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { withAuditContext } from "@/services/supabase/audit-context";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { isLocale } from "@/i18n/locales";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

async function handlePut(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  let body: unknown;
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

  const locale = (body as { locale?: unknown } | null)?.locale;
  if (!isLocale(locale)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "locale must be 'en' or 'ms'",
        },
      },
      { status: 400 },
    );
  }

  const { error } = await supabaseAdmin
    .from("users")
    .update({ locale })
    .eq("id", claims.id);
  if (error) {
    return internalErrorResponse(
      `PUT /api/v1/me/locale: failed to save the locale for user ${claims.id}`,
      error,
    );
  }

  return NextResponse.json({ data: { locale } });
}

export const PUT = withRequestLocale(
  withAuditContext("profile.locale", handlePut),
);
