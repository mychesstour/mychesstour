import { NextRequest, NextResponse } from "next/server";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { MAX_DEPENDENT_NAME_LENGTH } from "@/lib/guardianship/dependent-options";
import { afterResponse } from "@/lib/http/after-response";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { normalizeCountryCode } from "@/lib/reference/countries";
import { readIdentityDocument } from "@/services/profile/identity-document";
import { requestProfileClaim } from "@/services/profile-claims/claims";
import { notifyAdminsOfProfileClaim } from "@/services/profile-claims/notify";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { withAuditContext } from "@/services/supabase/audit-context";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";

const CONTEXT = "POST /api/v1/me/profile-claims";

function refuse(code: string, message: string, status: number): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status });
}

function readName(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= MAX_DEPENDENT_NAME_LENGTH ? name : null;
}

async function handlePost(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) {
    return refuse("UNAUTHORIZED", errorText("authRequired"), 401);
  }

  const limited = await enforceRateLimit("profileClaim", request, claims.id);
  if (limited) return limited;

  let body: Record<string, unknown> | null;
  try {
    body = await request.json();
  } catch {
    return refuse("INVALID_JSON", errorText("invalidJson"), 400);
  }

  const firstName = readName(body?.first_name);
  if (!firstName) {
    return refuse("VALIDATION_ERROR", errorText("firstNameRequired"), 400);
  }
  const lastName = readName(body?.last_name);
  if (!lastName) {
    return refuse("VALIDATION_ERROR", errorText("lastNameRequired"), 400);
  }

  const supabase = await createClient();
  const { data: player, error: playerError } = await supabase
    .from("players")
    .select("player_details(date_of_birth)")
    .eq("user_id", claims.id)
    .single();
  if (playerError) return internalErrorResponse(CONTEXT, playerError);

  const identity = readIdentityDocument(
    body ?? {},
    {
      date_of_birth: player.player_details?.date_of_birth ?? null,
      nationality: normalizeCountryCode(body?.nationality),
    },
    CONTEXT,
  );
  if (!identity.ok) return identity.response;

  const { requestId, error } = await requestProfileClaim({
    userId: claims.id,
    firstName,
    lastName,
    identity: identity.columns,
  });
  if (error) return internalErrorResponse(CONTEXT, error);

  if (requestId) afterResponse(() => notifyAdminsOfProfileClaim(requestId));

  return NextResponse.json({ data: { received: true } }, { status: 202 });
}

export const POST = withRequestLocale(
  withAuditContext("profile_claim.request", handlePost),
);
