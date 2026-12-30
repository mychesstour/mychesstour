import { createClient } from "@/services/supabase/server";
import { NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import type {
  ChessTitle,
  Gender,
  OkuStatus,
} from "@/app/[locale]/profile/types";
import type {
  GuardianshipBasis,
  GuardianshipRelationship,
} from "@/lib/guardianship/dependent-options";
import { errorText } from "@/i18n/api-locale";
import { ratingColumnsOf, type RatedProfile } from "@/lib/fide/rating";
import {
  nationalRatingIdsOf,
  type NationalRatingId,
  type NationalRatingIdRow,
} from "@/lib/national-ratings/ids";
import type { IdentityOnFile } from "@/lib/identity/document";
import {
  okuPrizeConsentOf,
  okuReviewNoteOf,
  okuStatusOf,
  type OkuConsentRow,
  type OkuVerificationRow,
} from "@/lib/oku/status";

const MAX_ACTIVE_DEPENDENTS = 10;

type AuthorisationMethod = "player_invite" | "guardian_attestation";

interface DependentProfile extends IdentityOnFile {
  date_of_birth: string | null;
  gender: Gender | null;
  nationality: string | null;
  fide_id: number | null;
  fide_rating_verified: boolean;
  title: ChessTitle | null;
  national_rating_ids: NationalRatingId[];
  oku_status: OkuStatus;
  oku_review_note: string | null;
  oku_prize_consent: boolean;
}

export interface DependentView extends DependentProfile {
  id: string;
  guardianship_id: string;
  first_name: string;
  last_name: string;
  has_account: boolean;
  contact_email: string | null;
  relationship: GuardianshipRelationship;
  basis: GuardianshipBasis;
  authorisation_method: AuthorisationMethod | null;
  created_at: string;
}

interface DependentRow {
  id: string;
  relationship: GuardianshipRelationship;
  basis: GuardianshipBasis;
  authorisation_method: AuthorisationMethod | null;
  created_at: string;
  dependent:
    | (Omit<
        DependentProfile,
        | "title"
        | "national_rating_ids"
        | "oku_status"
        | "oku_review_note"
        | "oku_prize_consent"
      > &
        RatedProfile & {
          oku: OkuVerificationRow | null;
          consents: OkuConsentRow[];
          national_rating_ids: NationalRatingIdRow[];
          id: string;
          first_name: string;
          last_name: string;
          user_id: string | null;
          contact_email: string | null;
        })
    | null;
}

const DEPENDENT_SELECT = `id, relationship, basis, authorisation_method,
  created_at,
  dependent:players!dependent_player_id(id, first_name, last_name, user_id,
    ...player_details(contact_email, date_of_birth, id_type, id_last4), gender, nationality, fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified, current:current_national_rating(rating)), oku:oku_verifications(status, review_note), consents:sensitive_data_consents(id, version, withdrawn_at),
    fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title))`;

function toDependentView(row: DependentRow): DependentView | null {
  if (!row.dependent) return null;
  const profile = row.dependent;
  const ratings = ratingColumnsOf(profile);
  return {
    id: row.dependent.id,
    guardianship_id: row.id,
    first_name: row.dependent.first_name,
    last_name: row.dependent.last_name,
    has_account: row.dependent.user_id !== null,
    contact_email: row.dependent.contact_email,
    relationship: row.relationship,
    basis: row.basis,
    authorisation_method: row.authorisation_method,
    created_at: row.created_at,
    date_of_birth: profile.date_of_birth ?? null,
    gender: profile.gender ?? null,
    nationality: profile.nationality ?? null,
    id_type: profile.id_type ?? null,
    id_last4: profile.id_last4 ?? null,
    fide_id: profile.fide_id ?? null,
    fide_rating_verified: profile.fide_rating_verified,
    title: ratings.title,
    national_rating_ids: nationalRatingIdsOf(profile.national_rating_ids),
    oku_status: okuStatusOf(profile.oku),
    oku_review_note: okuReviewNoteOf(profile.oku),
    oku_prize_consent: okuPrizeConsentOf(profile.consents),
  };
}

export type LoadResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: unknown };

export async function listDependents(
  guardianId: string,
): Promise<LoadResult<DependentView[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("guardianships")
    .select(DEPENDENT_SELECT)
    .eq("guardian_user_id", guardianId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error) return { ok: false, error };
  return {
    ok: true,
    data: (data ?? [])
      .map(toDependentView)
      .filter((view): view is DependentView => view !== null),
  };
}

export async function getDependent(
  guardianId: string,
  dependentId: string,
): Promise<LoadResult<DependentView | null>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("guardianships")
    .select(DEPENDENT_SELECT)
    .eq("guardian_user_id", guardianId)
    .eq("dependent_player_id", dependentId)
    .eq("status", "active")
    .maybeSingle();
  if (error) return { ok: false, error };
  return {
    ok: true,
    data: data ? toDependentView(data) : null,
  };
}

export function dependentNotFoundResponse(): NextResponse {
  return NextResponse.json(
    { error: { code: "NOT_FOUND", message: errorText("dependentNotFound") } },
    { status: 404 },
  );
}

export function dependentErrorResponse(
  error: { code?: string; message: string },
  action: string,
): NextResponse {
  const respond = (code: string, message: string, status: number) =>
    NextResponse.json({ error: { code, message } }, { status });
  const is = (sentinel: string) => error.message.startsWith(sentinel);

  if (is("DEPENDENT_NOT_FOUND")) return dependentNotFoundResponse();
  if (is("DEPENDENT_EXISTS")) {
    return respond("DEPENDENT_EXISTS", errorText("dependentAlreadyYours"), 409);
  }
  if (is("DEPENDENT_HAS_PENDING_PAYMENT")) {
    return respond(
      "PENDING_PAYMENT",
      errorText("dependentPaymentPending"),
      422,
    );
  }
  if (is("GUARDIANSHIP_LIMIT_REACHED")) {
    return respond(
      "DEPENDENT_LIMIT_REACHED",
      errorText("dependentsMax", { max: MAX_ACTIVE_DEPENDENTS }),
      422,
    );
  }
  if (is("GUARDIAN_HAS_HELPER")) {
    return respond(
      "GUARDIAN_HAS_HELPER",
      errorText("dependentsHelperBlocks"),
      409,
    );
  }
  if (is("GUARDIAN_NOT_ELIGIBLE")) {
    return respond("FORBIDDEN", errorText("dependentsOwnAccountOnly"), 403);
  }
  if (is("BASIS_AGE_MISMATCH")) {
    return respond(
      "BASIS_AGE_MISMATCH",
      errorText("dependentAgeMismatch"),
      422,
    );
  }
  if (is("INVALID_DEPENDENT")) {
    return respond(
      "VALIDATION_ERROR",
      errorText("dependentDetailsInvalid"),
      400,
    );
  }
  return internalErrorResponse(`Dependents: unexpected error ${action}`, error);
}
