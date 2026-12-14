import { NextResponse, type NextRequest } from "next/server";
import type {
  Gender,
  UpdateProfilePayload,
} from "@/app/[locale]/profile/types";
import {
  fetchFidePlayer,
  fideNameCheck,
  matchesFideName,
  saveFideRatings,
  type FidePlayer,
} from "@/services/fide/fide";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";
import { normalizeCountryCode } from "@/lib/reference/countries";

const VALID_GENDERS = new Set<string>(["male", "female"]);

const MAX_DB_INTEGER = 2147483647;

export const PROFILE_FIELDS_SELECT =
  "date_of_birth, gender, nationality, fide_id, mcf_id";

export interface ExistingProfileFields {
  date_of_birth: string | null;
  gender: Gender | null;
  nationality: string | null;
  fide_id: number | null;
  mcf_id: number | null;
}

export interface ProfileFieldsResult {
  update: UpdateProfilePayload;
  errors: string[];
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

function setOnceError(field: string): string {
  return `${field} can only be set once; contact support to change`;
}

function readPositiveInteger(
  body: Record<string, unknown>,
  field: "fide_id" | "mcf_id",
  existing: number | null | undefined,
  update: UpdateProfilePayload,
  errors: string[],
): void {
  if (!(field in body)) return;
  const value = body[field];
  if (value === null) {
    update[field] = null;
  } else if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_DB_INTEGER
  ) {
    update[field] = value;
  } else {
    errors.push(
      `${field} must be a positive integer no greater than ${MAX_DB_INTEGER} or null`,
    );
  }
  if (
    update[field] !== undefined &&
    existing != null &&
    update[field] !== existing
  ) {
    errors.push(setOnceError(field));
  }
}

export function validateProfileFields(
  body: Record<string, unknown>,
  existing: Partial<ExistingProfileFields> | null,
): ProfileFieldsResult {
  const errors: string[] = [];
  const update: UpdateProfilePayload = {};

  if ("gender" in body) {
    if (body.gender === null) {
      update.gender = null;
    } else if (
      typeof body.gender === "string" &&
      VALID_GENDERS.has(body.gender)
    ) {
      update.gender = body.gender as Gender;
    } else {
      errors.push("gender must be 'male', 'female', or null");
    }
    if (
      update.gender !== undefined &&
      existing?.gender != null &&
      update.gender !== existing.gender
    ) {
      errors.push(setOnceError("gender"));
    }
  }

  if ("title" in body) {
    errors.push("title is read from FIDE and cannot be edited");
  }

  readPositiveInteger(body, "fide_id", existing?.fide_id, update, errors);
  readPositiveInteger(body, "mcf_id", existing?.mcf_id, update, errors);

  if ("national_rating" in body) {
    errors.push("national_rating is read from MCF and cannot be edited");
  }

  if ("date_of_birth" in body) {
    if (body.date_of_birth === null) {
      update.date_of_birth = null;
    } else if (isCalendarDate(body.date_of_birth)) {
      update.date_of_birth = body.date_of_birth;
    } else {
      errors.push(
        "date_of_birth must be a valid calendar date (YYYY-MM-DD) or null",
      );
    }
    if (
      update.date_of_birth !== undefined &&
      existing?.date_of_birth != null &&
      update.date_of_birth !== existing.date_of_birth
    ) {
      errors.push(setOnceError("date_of_birth"));
    }
  }

  if ("nationality" in body) {
    if (body.nationality === null) {
      update.nationality = null;
    } else {
      const code = normalizeCountryCode(body.nationality);
      if (code) update.nationality = code;
      else
        errors.push("nationality must be an ISO 3166-1 alpha-2 code or null");
    }
    if (
      update.nationality !== undefined &&
      existing?.nationality != null &&
      update.nationality !== existing.nationality
    ) {
      errors.push(setOnceError("nationality"));
    }
  }

  return { update, errors };
}

export type FideFieldsResult =
  | { ok: true; fields: ReturnType<typeof fideNameCheck> }
  | { ok: false; response: NextResponse };

export async function resolveNewFideId(
  request: NextRequest,
  callerId: string,
  fideId: number,
  playerName: () => Promise<{ first_name: string; last_name: string } | null>,
): Promise<FideFieldsResult> {
  const limited = await enforceRateLimit("fideLookup", request, callerId);
  if (limited) return { ok: false, response: limited };

  let player: FidePlayer | null;
  try {
    player = await fetchFidePlayer(fideId);
  } catch (error) {
    console.error(
      `FIDE lookup unavailable for user %s (fide_id %d):`,
      callerId,
      fideId,
      error,
    );
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: "FIDE_UNAVAILABLE",
            message: errorText("fideUnavailable"),
          },
        },
        { status: 503 },
      ),
    };
  }

  if (player === null) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("fideNotFound", { id: fideId }),
          },
        },
        { status: 400 },
      ),
    };
  }

  const name = await playerName();
  const firstName = name?.first_name ?? "";
  const lastName = name?.last_name ?? "";
  if (!matchesFideName(firstName, lastName, player.name)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: "FIDE_NAME_MISMATCH",
            message: errorText("fideNameMismatch", {
              id: fideId,
              name: player.name,
              email: SUPPORT_EMAIL,
            }),
          },
        },
        { status: 422 },
      ),
    };
  }

  const syncedAt = new Date().toISOString();
  const ratingError = await saveFideRatings(fideId, syncedAt, player);
  if (ratingError) {
    return {
      ok: false,
      response: internalErrorResponse(
        `FIDE rating write failed for user ${callerId} (fide_id ${fideId})`,
        ratingError,
      ),
    };
  }

  return {
    ok: true,
    fields: fideNameCheck(player, firstName, lastName, syncedAt),
  };
}

type PlayerIdField = "fide_id" | "mcf_id";

const PLAYER_ID_FIELDS: readonly PlayerIdField[] = ["fide_id", "mcf_id"];

const PLAYER_ID_LABELS: Record<PlayerIdField, string> = {
  fide_id: "FIDE ID",
  mcf_id: "MCF ID",
};

const PLAYER_ID_INDEXES: Record<PlayerIdField, string> = {
  fide_id: "player_profiles_fide_id_key",
  mcf_id: "player_profiles_mcf_id_key",
};

function playerIdTakenResponse(
  field: PlayerIdField,
  value: number | null | undefined,
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "PLAYER_ID_TAKEN",
        message: errorText("playerIdTaken", {
          known: value != null ? "yes" : "no",
          label: PLAYER_ID_LABELS[field],
          value: value ?? "",
          email: SUPPORT_EMAIL,
        }),
      },
    },
    { status: 409 },
  );
}

export async function checkPlayerIdsAvailable(
  playerId: string,
  update: UpdateProfilePayload,
  existing: Partial<ExistingProfileFields> | null,
  context: string,
): Promise<NextResponse | null> {
  const changed = PLAYER_ID_FIELDS.filter(
    (field) => update[field] != null && update[field] !== existing?.[field],
  );
  if (changed.length === 0) return null;

  const { data, error } = await supabaseAdmin
    .from("player_profiles")
    .select("fide_id, mcf_id")
    .neq("id", playerId)
    .or(changed.map((field) => `${field}.eq.${update[field]}`).join(","));
  if (error) {
    return internalErrorResponse(`${context}: player ID check failed`, error);
  }

  const rows = (data ?? []) as Pick<ExistingProfileFields, PlayerIdField>[];
  const taken = changed.find((field) =>
    rows.some((row) => row[field] === update[field]),
  );
  return taken ? playerIdTakenResponse(taken, update[taken]) : null;
}

export function playerIdConflictResponse(
  error: { code?: string; message?: string; details?: string } | null,
  update: UpdateProfilePayload,
): NextResponse | null {
  if (error?.code !== "23505") return null;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  const field = PLAYER_ID_FIELDS.find((f) =>
    text.includes(PLAYER_ID_INDEXES[f]),
  );
  return field ? playerIdTakenResponse(field, update[field]) : null;
}
