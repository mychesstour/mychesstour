import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { escapeLike } from "@/lib/text/escape-like";

const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 10;

/**
 * Approved organizations by name, for picking a payout beneficiary. Name and id only.
 * Whether an organization can actually receive a payout is decided at nomination,
 * and is not revealed here.
 */
async function handleGet(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const query = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (query.length < MIN_QUERY_LENGTH) {
    return NextResponse.json({ data: [] }, { status: 200 });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .select("id, name")
    .not("approved_at", "is", null)
    .is("deleted_at", null)
    .ilike("name", `%${escapeLike(query)}%`)
    .order("name")
    .limit(MAX_RESULTS);

  if (error) {
    return internalErrorResponse(
      "GET /api/v1/organizations/search: error",
      error,
    );
  }

  return NextResponse.json({ data: data ?? [] }, { status: 200 });
}

export const GET = withRequestLocale(handleGet);
