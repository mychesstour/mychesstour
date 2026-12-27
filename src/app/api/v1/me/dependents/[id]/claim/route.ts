import { createClient } from "@/services/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { withAuditContext } from "@/services/supabase/audit-context";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { UUID_RE } from "@/app/api/v1/organizations/_lib/authorize-org";
import { validateEmail } from "@/services/auth/auth-validation";
import { sendAccountClaimEmail } from "@/services/email/email";
import {
  generateInvitationToken,
  hashInvitationToken,
} from "@/services/organizations/invitations";
import {
  dependentNotFoundResponse,
  getDependent,
  type DependentView,
} from "@/services/guardianship/dependents";
import {
  accountClaimErrorResponse,
  accountClaimUrl,
  cancelAccountHandover,
  startAccountHandover,
} from "@/services/guardianship/account-claims";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

type RouteContext = { params: Promise<{ id: string }> };

type Resolved =
  | { ok: true; guardianId: string; dependent: DependentView }
  | { ok: false; response: NextResponse };

async function resolve(
  context: RouteContext,
  label: string,
): Promise<Resolved> {
  const { id } = await context.params;
  const claims = await getAuthClaims();
  if (!claims) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: { code: "UNAUTHORIZED", message: errorText("authRequired") },
        },
        { status: 401 },
      ),
    };
  }
  if (!UUID_RE.test(id)) {
    return { ok: false, response: dependentNotFoundResponse() };
  }
  const result = await getDependent(claims.id, id);
  if (!result.ok) {
    return {
      ok: false,
      response: internalErrorResponse(`${label}: lookup failed`, result.error),
    };
  }
  if (!result.data) return { ok: false, response: dependentNotFoundResponse() };
  return { ok: true, guardianId: claims.id, dependent: result.data };
}

async function guardianName(guardianId: string): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("players")
    .select("first_name, last_name")
    .eq("user_id", guardianId)
    .maybeSingle();
  const row = data as {
    first_name: string | null;
    last_name: string | null;
  } | null;
  return (
    [row?.first_name, row?.last_name].filter(Boolean).join(" ") ||
    "Your guardian"
  );
}

async function handlePost(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const label = "POST /api/v1/me/dependents/[id]/claim";
  const resolved = await resolve(context, label);
  if (!resolved.ok) return resolved.response;
  const { guardianId, dependent } = resolved;

  const limited = await enforceRateLimit("accountClaim", request, guardianId);
  if (limited) return limited;

  let body: { target_email?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }

  const targetEmail =
    typeof body?.target_email === "string"
      ? body.target_email.trim().toLowerCase()
      : "";
  if (!validateEmail(targetEmail) || targetEmail.length > 255) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("playerOwnEmail"),
        },
      },
      { status: 400 },
    );
  }

  const token = generateInvitationToken();
  const { data: claim, error } = await startAccountHandover({
    guardianId,
    dependentId: dependent.id,
    targetEmail,
    tokenHash: hashInvitationToken(token),
  });
  if (error) return accountClaimErrorResponse(error, "starting a handover");

  let emailSent = true;
  try {
    await sendAccountClaimEmail(
      claim.target_email,
      {
        playerName: dependent.first_name,
        guardianName: await guardianName(guardianId),
        claimUrl: accountClaimUrl(token, apiLocale()),
      },
      apiLocale(),
    );
  } catch (err) {
    emailSent = false;
    console.error(`${label}: handover email failed`, err);
  }

  return NextResponse.json(
    {
      data: {
        target_email: claim.target_email,
        expires_at: claim.expires_at,
        email_sent: emailSent,
      },
    },
    { status: 201 },
  );
}

async function handleDelete(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const label = "DELETE /api/v1/me/dependents/[id]/claim";
  const resolved = await resolve(context, label);
  if (!resolved.ok) return resolved.response;

  const { data, error } = await cancelAccountHandover(resolved.dependent.id);
  if (error) return accountClaimErrorResponse(error, "cancelling a handover");

  return NextResponse.json({ data: { cancelled: data === true } });
}

export const POST = withRequestLocale(
  withAuditContext("dependent.claim.start", handlePost),
);
export const DELETE = withRequestLocale(
  withAuditContext("dependent.claim.cancel", handleDelete),
);
