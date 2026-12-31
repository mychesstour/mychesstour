import { requestLocale } from "@/i18n/request-locale";
import { translatorFor } from "@/i18n/translator";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { withAuditContext } from "@/services/supabase/audit-context";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { isUnderAdultAge } from "@/lib/auth/adult-age";
import {
  resolveNationalRatingIds,
  saveNationalRatingIds,
  checkPlayerIdsAvailable,
  splitProfileUpdate,
  fideIdConflictResponse,
  resolveFideId,
  validateProfileFields,
} from "@/services/profile/profile-fields";
import {
  hasIdentityFields,
  identityConflictResponse,
  identityInUse,
  isIdentityConflict,
  readNewIdentityDocument,
  type IdentityColumns,
} from "@/services/profile/identity-document";
import { CONTACT_EMAIL_RE } from "@/lib/guardianship/dependent-options";
import {
  dependentErrorResponse,
  getDependent,
} from "@/services/guardianship/dependents";
import {
  resolveDependentForCaller,
  type ResolvedDependent,
} from "@/services/guardianship/resolve-dependent";
import { agedOutResponse } from "@/services/guardianship/aged-out-response";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

type RouteContext = { params: Promise<{ id: string }> };

async function resolveDependent(
  context: RouteContext,
  action: string,
): Promise<ResolvedDependent> {
  const { id } = await context.params;
  return resolveDependentForCaller(id, `${action} /api/v1/me/dependents/[id]`);
}

async function handleGet(
  _request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const resolved = await resolveDependent(context, "GET");
  if (!resolved.ok) return resolved.response;
  return NextResponse.json({ data: resolved.dependent });
}

async function handlePatch(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const resolved = await resolveDependent(context, "PATCH");
  if (!resolved.ok) return resolved.response;
  const { guardianId, dependent } = resolved;
  const agedOut = agedOutResponse(dependent);
  if (agedOut) return agedOut;

  const limited = await enforceRateLimit("dependentSave", request, guardianId);
  if (limited) return limited;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "INVALID_JSON", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("bodyNotObject"),
        },
      },
      { status: 400 },
    );
  }

  const { update, errors } = validateProfileFields(body, dependent);

  let contactEmailUpdate: { value: string | null } | null = null;
  if ("contact_email" in body) {
    const raw = body.contact_email;
    const email = typeof raw === "string" ? raw.trim().toLowerCase() : null;
    if (dependent.has_account || dependent.basis === "minor") {
      errors.push(
        "contact_email can only be set for a dependent aged 18 or over who has no login",
      );
    } else if (raw === null || email === "") {
      contactEmailUpdate = { value: null };
    } else if (email && CONTACT_EMAIL_RE.test(email) && email.length <= 255) {
      contactEmailUpdate = { value: email };
    } else {
      errors.push("contact_email must be a valid email address or null");
    }
  }

  if (errors.length > 0) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errors.join("; ") } },
      { status: 400 },
    );
  }

  if (
    dependent.has_account &&
    update.date_of_birth != null &&
    update.date_of_birth !== dependent.date_of_birth &&
    isUnderAdultAge(update.date_of_birth)
  ) {
    return NextResponse.json(
      {
        error: {
          code: "UNDER_18",
          message: translatorFor(requestLocale(request))(
            "Validation.under18SelfAccount",
          ),
        },
      },
      { status: 422 },
    );
  }

  let identity: IdentityColumns | null = null;
  if (hasIdentityFields(body)) {
    const read = readNewIdentityDocument(
      body,
      dependent,
      update,
      "PATCH /api/v1/me/dependents/[id]",
    );
    if (!read.ok) return read.response;
    identity = read.columns;
  }

  if (
    Object.keys(update).length === 0 &&
    contactEmailUpdate === null &&
    identity === null
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("noValidFields"),
        },
      },
      { status: 400 },
    );
  }

  const idTaken = await checkPlayerIdsAvailable(
    dependent.id,
    update,
    dependent,
    "PATCH /api/v1/me/dependents/[id]",
  );
  if (idTaken) return idTaken;

  if (identity) {
    const inUse = await identityInUse(
      identity,
      dependent.id,
      "PATCH /api/v1/me/dependents/[id]",
    );
    if (inUse) return inUse;
  }

  const nationalRatingIds = await resolveNationalRatingIds(
    update,
    dependent,
    "PATCH /api/v1/me/dependents/[id]",
  );
  if (!nationalRatingIds.ok) return nationalRatingIds.response;

  const fideId = await resolveFideId(
    request,
    guardianId,
    body,
    update,
    dependent,
  );
  if (!fideId.ok) return fideId.response;

  const { players: playerUpdate, details } = splitProfileUpdate(
    update,
    fideId.verified,
  );
  const detailsUpdate = {
    ...details,
    ...identity,
    ...(contactEmailUpdate && { contact_email: contactEmailUpdate.value }),
  };
  if (Object.keys(detailsUpdate).length > 0) {
    const { error } = await supabaseAdmin
      .from("player_details")
      .update(detailsUpdate)
      .eq("player_id", dependent.id);
    if (identity && isIdentityConflict(error)) {
      return identityConflictResponse(
        identity,
        dependent.id,
        "PATCH /api/v1/me/dependents/[id]",
      );
    }
    if (error) {
      return internalErrorResponse(
        "PATCH /api/v1/me/dependents/[id]: details update failed",
        error,
      );
    }
  }

  if (Object.keys(playerUpdate).length > 0) {
    const { error } = await supabaseAdmin
      .from("players")
      .update(playerUpdate)
      .eq("id", dependent.id);
    if (error) {
      return (
        fideIdConflictResponse(error, update) ??
        internalErrorResponse(
          "PATCH /api/v1/me/dependents/[id]: profile update failed",
          error,
        )
      );
    }
  }

  const nationalRatingIdError = await saveNationalRatingIds(
    dependent.id,
    nationalRatingIds.changes,
    "PATCH /api/v1/me/dependents/[id]",
  );
  if (nationalRatingIdError) return nationalRatingIdError;

  const refreshed = await getDependent(guardianId, dependent.id);
  if (!refreshed.ok || !refreshed.data) {
    return internalErrorResponse(
      "PATCH /api/v1/me/dependents/[id]: updated dependent could not be read back",
      refreshed.ok ? undefined : refreshed.error,
    );
  }
  return NextResponse.json({ data: refreshed.data });
}

interface UpcomingRegistration {
  registration_id: string;
  tournament_id: string;
  tournament_name: string;
  start_date: string;
}

async function handleDelete(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const resolved = await resolveDependent(context, "DELETE");
  if (!resolved.ok) return resolved.response;
  const { guardianId, dependent } = resolved;

  const limited = await enforceRateLimit("dependentSave", request, guardianId);
  if (limited) return limited;

  const { data, error } = await supabaseAdmin.rpc("revoke_dependent", {
    p_guardian_user_id: guardianId,
    p_dependent_player_id: dependent.id,
  });
  if (error) return dependentErrorResponse(error, "revoking a dependent");

  const upcoming =
    (data as { upcoming_registrations?: UpcomingRegistration[] })
      .upcoming_registrations ?? [];

  return NextResponse.json({
    data: {
      id: dependent.id,
      revoked: true,
      upcoming_registrations: upcoming,
      warning:
        upcoming.length > 0
          ? `${dependent.first_name} is still registered for ${upcoming.length} upcoming ${upcoming.length === 1 ? "tournament" : "tournaments"}. Those registrations stay in place; you can no longer manage them.`
          : null,
    },
  });
}

export const GET = withRequestLocale(handleGet);
export const PATCH = withRequestLocale(
  withAuditContext("dependent.update", handlePatch),
);
export const DELETE = withRequestLocale(
  withAuditContext("dependent.revoke", handleDelete),
);
