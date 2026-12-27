import { createClient } from "@/services/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { withAuditContext } from "@/services/supabase/audit-context";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import { sendHelperInvitationEmail } from "@/services/email/email";
import { localeForAddress } from "@/services/email/recipients";
import { translatorFor } from "@/i18n/translator";
import {
  generateInvitationToken,
  hashInvitationToken,
  personName,
} from "@/services/organizations/invitations";
import {
  helperErrorResponse,
  helperInvitationUrl,
  loadHelpersOverview,
} from "@/services/guardianship/helpers";
import {
  HELPER_RELATIONSHIPS,
  isHelperRelationship,
} from "@/lib/guardianship/helper-relationships";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";

export const runtime = "nodejs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function unauthorized(): NextResponse {
  return NextResponse.json(
    { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
    { status: 401 },
  );
}

async function handleGet(): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) return unauthorized();

  const supabase = await createClient();
  const profileRes = await supabase
    .from("players")
    .select("...player_details(date_of_birth)")
    .eq("user_id", claims.id)
    .maybeSingle();
  if (profileRes.error) {
    return internalErrorResponse(
      "GET /api/v1/me/helpers: account lookup failed",
      profileRes.error,
    );
  }

  const dateOfBirth = profileRes.data?.date_of_birth ?? null;
  const canInvite =
    profileRes.data !== null && !(dateOfBirth && isUnderAdultAge(dateOfBirth));

  const overview = await loadHelpersOverview(claims.id, canInvite);
  if (!overview.ok) {
    return internalErrorResponse(
      "GET /api/v1/me/helpers: load failed",
      overview.error,
    );
  }
  return NextResponse.json({ data: overview.data });
}

async function handlePost(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();
  if (!claims) return unauthorized();

  const limited = await enforceRateLimit("helperInvite", request, claims.id);
  if (limited) return limited;

  let body: { target_email?: unknown; relationship?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }

  const email =
    typeof body?.target_email === "string"
      ? body.target_email.trim().toLowerCase()
      : "";
  const errors: string[] = [];
  if (!EMAIL_RE.test(email) || email.length > 255) {
    errors.push("target_email must be a valid email address");
  }
  if (!isHelperRelationship(body?.relationship)) {
    errors.push(
      `relationship must be one of: ${HELPER_RELATIONSHIPS.join(", ")}`,
    );
  }
  if (errors.length > 0) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errors.join("; ") } },
      { status: 400 },
    );
  }
  const relationship =
    body.relationship as (typeof HELPER_RELATIONSHIPS)[number];

  const token = generateInvitationToken();
  const { data, error } = await supabaseAdmin.rpc("create_helper_invitation", {
    p_player_user_id: claims.id,
    p_email: email,
    p_relationship: relationship,
    p_token_hash: hashInvitationToken(token),
  });
  if (error) return helperErrorResponse(error, "creating a helper invitation");

  const invitation = data as {
    invitation_id: string;
    email: string;
    expires_at: string;
  };

  const supabase = await createClient();
  const { data: player } = await supabase
    .from("players")
    .select("first_name, last_name")
    .eq("user_id", claims.id)
    .single();

  let emailSent = true;
  try {
    const locale = await localeForAddress(invitation.email, apiLocale());
    const t = translatorFor(locale);
    await sendHelperInvitationEmail(
      invitation.email,
      {
        playerName: personName(player) ?? t("Emails.playerFallback"),
        relationshipLabel: t(`HelperRelationship.${relationship}`),
        invitationUrl: helperInvitationUrl(token, locale),
      },
      locale,
    );
  } catch (err) {
    emailSent = false;
    console.error(
      "POST /api/v1/me/helpers: invitation email failed for invitation",
      invitation.invitation_id,
      err,
    );
  }

  return NextResponse.json(
    {
      data: {
        id: invitation.invitation_id,
        target_email: invitation.email,
        relationship,
        expires_at: invitation.expires_at,
        email_sent: emailSent,
      },
    },
    { status: 201 },
  );
}

export const GET = withRequestLocale(handleGet);
export const POST = withRequestLocale(
  withAuditContext("helper.invite", handlePost),
);
