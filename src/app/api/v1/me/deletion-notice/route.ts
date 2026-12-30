import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { withAuditContext } from "@/services/supabase/audit-context";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

async function handleDelete(_request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const { error } = await supabaseAdmin
    .from("users")
    .update({ deletion_cancelled_at: null })
    .eq("id", claims.id);
  if (error) {
    return internalErrorResponse(
      `DELETE /api/v1/me/deletion-notice: failed to clear the notice for user ${claims.id}`,
      error,
    );
  }

  return NextResponse.json({ data: { deletion_cancelled_at: null } });
}

export const DELETE = withRequestLocale(
  withAuditContext("account.deletion_notice", handleDelete),
);
