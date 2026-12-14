import { requestLocale } from "@/i18n/request-locale";
import { translatorFor } from "@/i18n/translator";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { NextRequest, NextResponse } from "next/server";
import {
  PROFILE_FIELDS_SELECT,
  checkPlayerIdsAvailable,
  playerIdConflictResponse,
  resolveNewFideId,
  validateProfileFields,
  type ExistingProfileFields,
} from "@/services/profile/profile-fields";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import {

  isUnderAdultAge,
} from "@/lib/auth/adult-age";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { fideRatingOf, ratingColumnsOf } from "@/lib/fide/rating";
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

  const [
    { data: userData, error: userError },
    { data: profileData },
    { data: bankData },
  ] = await Promise.all([
      supabaseAdmin
        .from("users")
        .select("id, email, avatar_path")
        .eq("id", claims.id)
        .single(),
      supabaseAdmin
        .from("player_profiles")
        .select(
          "id, first_name, last_name, date_of_birth, gender, nationality, oku_status, oku_rejection_reason, fide_id, fide_rating_synced_at, fide_verified_name, mcf_id, fide_name_verified, fide:current_fide_rating(standard_rating, rapid_rating, blitz_rating, title), mcf:current_mcf_rating(rating)",
        )
        .eq("user_id", claims.id)
        .maybeSingle(),
      // The prize destination (#523): only the active row.
      supabaseAdmin
        .from("player_bank_accounts")
        .select(
          "bank_name, bank_code, account_holder, account_number, status, rejection_reason, bank_holder_name, player:player_profiles!player_id!inner(user_id)",
        )
        .eq("player.user_id", claims.id)
        .eq("is_active", true)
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
      avatar_url: avatarUrl(userData.avatar_path),
      date_of_birth: profileData?.date_of_birth ?? null,
      gender: profileData?.gender ?? null,
      nationality: profileData?.nationality ?? null,
      oku_status: profileData?.oku_status ?? "none",
      oku_rejection_reason: profileData?.oku_rejection_reason ?? null,
      fide_id: profileData?.fide_id ?? null,
      fide_rating: fideRatingOf(ratings),
      fide_rating_synced_at: profileData?.fide_rating_synced_at ?? null,
      fide_name_verified: profileData?.fide_name_verified ?? null,
      fide_verified_name: profileData?.fide_verified_name ?? null,
      title: ratings.title,
      mcf_id: profileData?.mcf_id ?? null,
      national_rating: ratings.national_rating,
      bank_name: bankData?.bank_name ?? null,
      bank_code: bankData?.bank_code ?? null,
      bank_account_holder: bankData?.account_holder ?? null,
      // Never expose the full account number; only the last 4 digits for display.
      bank_account_number_last4: bankData?.account_number
        ? bankData.account_number.slice(-4)
        : null,
      bank_account_status: bankData?.status ?? null,
      bank_account_rejection_reason: bankData?.rejection_reason ?? null,
      bank_holder_name: bankData?.bank_holder_name ?? null,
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
  const { data: existing } = await supabaseAdmin
    .from("player_profiles")
    .select(`id, first_name, last_name, ${PROFILE_FIELDS_SELECT}`)
    .eq("user_id", claims.id)
    .maybeSingle<
      ExistingProfileFields & { id: string; first_name: string; last_name: string }
    >();

  const { update, errors } = validateProfileFields(body, existing);

  let avatarUpdate: { value: string | null } | null = null;
  if ("avatar_path" in body) {
    if (body.avatar_path === null) {
      avatarUpdate = { value: null };
    } else if (isOwnAvatarPath(body.avatar_path, "users", claims.id)) {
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

  if (Object.keys(update).length === 0 && avatarUpdate === null) {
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

  const idTaken = await checkPlayerIdsAvailable(
    existing.id,
    update,
    existing,
    "PATCH /api/v1/profile",
  );
  if (idTaken) return idTaken;

  let fideFields = {};
  if (update.fide_id != null && update.fide_id !== existing?.fide_id) {
    const fide = await resolveNewFideId(
      request,
      claims.id,
      update.fide_id,
      async () => existing,
    );
    if (!fide.ok) return fide.response;
    fideFields = fide.fields;
  }

  if (Object.keys(update).length > 0) {
    const { error } = await supabaseAdmin
      .from("player_profiles")
      .update({ ...update, ...fideFields })
      .eq("id", existing.id);

    if (error) {
      return (
        playerIdConflictResponse(error, update) ??
        internalErrorResponse("PATCH /api/v1/profile: error", error)
      );
    }
  }

  if (avatarUpdate !== null) {
    const { data: existingUser } = await supabaseAdmin
      .from("users")
      .select("avatar_path")
      .eq("id", claims.id)
      .single();

    const { error } = await supabaseAdmin
      .from("users")
      .update({ avatar_path: avatarUpdate.value })
      .eq("id", claims.id);

    if (error) {
      return internalErrorResponse(
        "PATCH /api/v1/profile: error",
        error,
      );
    }

    const oldPath = existingUser?.avatar_path ?? null;
    if (oldPath && oldPath !== avatarUpdate.value) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(AVATAR_BUCKET)
        .remove([oldPath]);
      if (removeError) {
        console.error(
          "Failed to delete previous avatar for user ID:",
          claims.id,
          removeError,
        );
      }
    }
  }

  return NextResponse.json({ success: true }, { status: 200 });
}

export const PATCH = withRequestLocale(withAuditContext("profile.update", handlePatch));
export const GET = withRequestLocale(handleGet);
