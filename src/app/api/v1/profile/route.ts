import { createClient } from "@/services/supabase/server";
import { requestLocale } from "@/i18n/request-locale";
import { translatorFor } from "@/i18n/translator";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { NextRequest, NextResponse } from "next/server";
import {
  PROFILE_FIELDS_SELECT,
  resolveNationalRatingIds,
  saveNationalRatingIds,
  checkPlayerIdsAvailable,
  splitProfileUpdate,
  fideIdConflictResponse,
  resolveFideId,
  validateProfileFields,
  type ExistingProfileFields,
} from "@/services/profile/profile-fields";
import {
  hasIdentityFields,
  identityConflictResponse,
  identityInUse,
  isIdentityConflict,
  readNewIdentityDocument,
  type IdentityColumns,
} from "@/services/profile/identity-document";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  okuPrizeConsentOf,
  okuReviewNoteOf,
  okuStatusOf,
} from "@/lib/oku/status";
import { withAuditContext } from "@/services/supabase/audit-context";
import {

  isUnderAdultAge,
} from "@/lib/auth/adult-age";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import {
  fideNameVerified,
  fideRatingOf,
  ratingColumnsOf,
} from "@/lib/fide/rating";
import { nationalRatingIdsOf } from "@/lib/national-ratings/ids";
import {
  AVATAR_BUCKET,
  avatarUrl,
  isOwnAvatarPath,
} from "@/lib/storage/avatar";

async function handleGet(): Promise<NextResponse> {
  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const supabase = await createClient();
  const [{ data: userData, error: userError }, { data: profileData }] =
    await Promise.all([
      supabase
        .from("users")
        .select("id, email")
        .eq("id", claims.id)
        .single(),
      supabase
        .from("players")
        .select(
          "id, first_name, last_name, avatar_path, ...player_details(date_of_birth, id_type, id_last4), gender, nationality, oku:oku_verifications(status, review_note), consents:sensitive_data_consents(id, version, withdrawn_at), fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified, current:current_national_rating(rating)), fide:current_fide_rating(standard, rapid, blitz, updated_at), fide_player:fide_players!fide_id(name, title)",
        )
        .eq("user_id", claims.id)
        .maybeSingle(),
    ]);

  if (userError || !userData || !profileData) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("userNotFound") } },
      { status: 404 },
    );
  }

  const ratings = ratingColumnsOf(profileData);
  return NextResponse.json({
    data: {
      id: userData.id,
      player_id: profileData.id,
      email: userData.email,
      first_name: profileData.first_name,
      last_name: profileData.last_name,
      avatar_url: avatarUrl(profileData.avatar_path),
      date_of_birth: profileData?.date_of_birth ?? null,
      id_type: profileData.id_type ?? null,
      id_last4: profileData.id_last4 ?? null,
      gender: profileData?.gender ?? null,
      nationality: profileData?.nationality ?? null,
      oku_status: okuStatusOf(profileData.oku),
      oku_review_note: okuReviewNoteOf(profileData.oku),
      oku_prize_consent: okuPrizeConsentOf(profileData.consents),
      fide_id: profileData?.fide_id ?? null,
      fide_rating_verified: profileData.fide_rating_verified,
      fide_rating: fideRatingOf(ratings),
      fide_rating_updated_at: profileData.fide?.updated_at ?? null,
      fide_name_verified: fideNameVerified(profileData),
      fide_name: profileData.fide_player?.name ?? null,
      title: ratings.title,
      national_rating_ids: nationalRatingIdsOf(profileData.national_rating_ids),
    },
  });
}

async function handlePatch(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const limited = await enforceRateLimit("profileSave", request, claims.id);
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

  // Existing values, used to enforce set-once / never-editable rules so a
  // crafted request cannot bypass the UI lock. A missing row means all-null.
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from("players")
    .select(`id, first_name, last_name, avatar_path, ${PROFILE_FIELDS_SELECT}`)
    .eq("user_id", claims.id)
    .maybeSingle<
      ExistingProfileFields & {
        id: string;
        first_name: string;
        last_name: string;
        avatar_path: string | null;
      }
    >();

  const { update, errors } = validateProfileFields(body, existing);

  let avatarUpdate: { value: string | null } | null = null;
  if ("avatar_path" in body) {
    if (body.avatar_path === null) {
      avatarUpdate = { value: null };
    } else if (
      existing &&
      isOwnAvatarPath(body.avatar_path, "players", existing.id)
    ) {
      avatarUpdate = { value: body.avatar_path };
    } else {
      errors.push(
        "avatar_path must be a file in your own avatars folder, or null",
      );
    }
  }

  if (errors.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errors.join("; "),
        },
      },
      { status: 400 },
    );
  }

  if (
    update.date_of_birth != null &&
    update.date_of_birth !== existing?.date_of_birth &&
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

  const givesIdentity = hasIdentityFields(body);
  if (
    Object.keys(update).length === 0 &&
    avatarUpdate === null &&
    !givesIdentity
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

  if (!existing) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: errorText("userNotFound") } },
      { status: 404 },
    );
  }

  let identity: IdentityColumns | null = null;
  if (givesIdentity) {
    const read = readNewIdentityDocument(
      body,
      { ...existing, id_type: existing.id_type ?? null },
      update,
      "PATCH /api/v1/profile",
    );
    if (!read.ok) return read.response;
    identity = read.columns;
  }

  const idTaken = await checkPlayerIdsAvailable(
    existing.id,
    update,
    existing,
    "PATCH /api/v1/profile",
  );
  if (idTaken) return idTaken;

  if (identity) {
    const inUse = await identityInUse(
      identity,
      existing.id,
      "PATCH /api/v1/profile",
    );
    if (inUse) return inUse;
  }

  const nationalRatingIds = await resolveNationalRatingIds(
    update,
    existing,
    "PATCH /api/v1/profile",
  );
  if (!nationalRatingIds.ok) return nationalRatingIds.response;

  const fideId = await resolveFideId(
    request,
    claims.id,
    body,
    update,
    existing,
  );
  if (!fideId.ok) return fideId.response;

  const { players: playerUpdate, details } = splitProfileUpdate(
    update,
    fideId.verified,
  );
  const detailsUpdate = { ...details, ...identity };
  if (Object.keys(detailsUpdate).length > 0) {
    const { error } = await supabaseAdmin
      .from("player_details")
      .update(detailsUpdate)
      .eq("player_id", existing.id);

    if (identity && isIdentityConflict(error)) {
      return identityConflictResponse(
        identity,
        existing.id,
        "PATCH /api/v1/profile",
      );
    }
    if (error) {
      return internalErrorResponse("PATCH /api/v1/profile: error", error);
    }
  }

  if (Object.keys(playerUpdate).length > 0) {
    const { error } = await supabaseAdmin
      .from("players")
      .update(playerUpdate)
      .eq("id", existing.id);

    if (error) {
      return (
        fideIdConflictResponse(error, update) ??
        internalErrorResponse("PATCH /api/v1/profile: error", error)
      );
    }
  }

  const nationalRatingIdError = await saveNationalRatingIds(
    existing.id,
    nationalRatingIds.changes,
    "PATCH /api/v1/profile",
  );
  if (nationalRatingIdError) return nationalRatingIdError;

  if (avatarUpdate !== null) {
    const { error } = await supabaseAdmin
      .from("players")
      .update({ avatar_path: avatarUpdate.value })
      .eq("id", existing.id);

    if (error) {
      return internalErrorResponse(
        "PATCH /api/v1/profile: error",
        error,
      );
    }

    const oldPath = existing.avatar_path;
    if (oldPath && oldPath !== avatarUpdate.value) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(AVATAR_BUCKET)
        .remove([oldPath]);
      if (removeError) {
        console.error(
          "Failed to delete previous avatar for player ID:",
          existing.id,
          removeError,
        );
      }
    }
  }

  return NextResponse.json({ success: true }, { status: 200 });
}

export const PATCH = withRequestLocale(withAuditContext("profile.update", handlePatch));
export const GET = withRequestLocale(handleGet);
