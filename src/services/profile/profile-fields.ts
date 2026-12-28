import { createAnonClient } from "@/services/supabase/anon";
import { NextResponse, type NextRequest } from "next/server";
import type {
  Gender,
  UpdateProfilePayload,
} from "@/app/[locale]/profile/types";
import {
  fetchFidePlayer,
  saveFideRatings,
  saveUnlistedFidePlayer,
  type FidePlayer,
} from "@/services/fide/fide";
import type { IdType } from "@/lib/identity/document";
import { matchesFideName, matchesNationalName } from "@/lib/fide/name";
import { FIDE_ID_UNLISTED } from "@/lib/reference/fide";
import { MCF_COUNTRY, MCF_ID_UNLISTED } from "@/lib/reference/mcf";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";
import { normalizeCountryCode } from "@/lib/reference/countries";

const VALID_GENDERS = new Set<string>(["male", "female"]);

const MAX_DB_INTEGER = 2147483647;

export const PROFILE_FIELDS_SELECT =
  "gender, nationality, fide_id, fide_rating_verified, national_rating_id, national_rating_verified, ...player_details(date_of_birth, id_type)";

export interface ExistingProfileFields {
  date_of_birth: string | null;
  id_type: IdType | null;
  gender: Gender | null;
  nationality: string | null;
  fide_id: number | null;
  fide_rating_verified: boolean;
  national_rating_id: number | null;
  national_rating_verified: boolean;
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
  field: "fide_id" | "national_rating_id",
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

  readPositiveInteger(
    body,
    "fide_id",
    existing?.fide_rating_verified ? existing.fide_id : null,
    update,
    errors,
  );
  readPositiveInteger(
    body,
    "national_rating_id",
    existing?.national_rating_verified ? existing.national_rating_id : null,
    update,
    errors,
  );

  if ("national_rating" in body) {
    errors.push("national_rating is read from MCF and cannot be edited");
  }

  if ("date_of_birth" in body) {
    if (isCalendarDate(body.date_of_birth)) {
      update.date_of_birth = body.date_of_birth;
    } else {
      errors.push("date_of_birth must be a valid calendar date (YYYY-MM-DD)");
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

export type PlayerIdResult =
  | { ok: true; verified: boolean }
  | { ok: false; response: NextResponse };

type NamedProfile = Partial<ExistingProfileFields> & {
  first_name: string;
  last_name: string;
};

export async function resolveFideId(
  request: NextRequest,
  callerId: string,
  body: Record<string, unknown>,
  update: UpdateProfilePayload,
  existing: NamedProfile,
): Promise<PlayerIdResult> {
  const fideId = update.fide_id;
  if (fideId == null) return { ok: true, verified: false };
  const unchanged = fideId === existing.fide_id;
  if (unchanged && existing.fide_rating_verified)
    return { ok: true, verified: true };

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
    if (unchanged) return { ok: true, verified: false };
    if (body.accept_unlisted_fide_id === true) {
      const unlistedError = await saveUnlistedFidePlayer(
        fideId,
        new Date().toISOString(),
      );
      if (!unlistedError) return { ok: true, verified: false };
      return {
        ok: false,
        response: internalErrorResponse(
          `Unlisted FIDE ID write failed for user ${callerId} (fide_id ${fideId})`,
          unlistedError,
        ),
      };
    }
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: FIDE_ID_UNLISTED,
            message: errorText("fideUnlisted", { id: fideId }),
          },
        },
        { status: 409 },
      ),
    };
  }

  if (!matchesFideName(existing.first_name, existing.last_name, player.name)) {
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

  return { ok: true, verified: true };
}

function fideIdColumns(id: number | null | undefined, verified: boolean) {
  if (id === undefined) return {};
  return { fide_id: id, fide_rating_verified: verified };
}

function nationalIdColumns(id: number | null | undefined, verified: boolean) {
  if (id === undefined) return {};
  return {
    national_rating_id: id,
    national_rating_country: id === null ? null : MCF_COUNTRY,
    national_rating_verified: verified,
  };
}

export function splitProfileUpdate(
  update: UpdateProfilePayload,
  verified: { fideId: boolean; nationalId: boolean },
) {
  const { fide_id, national_rating_id, date_of_birth, ...rest } = update;
  return {
    players: {
      ...rest,
      ...fideIdColumns(fide_id, verified.fideId),
      ...nationalIdColumns(national_rating_id, verified.nationalId),
    },
    details: date_of_birth == null ? {} : { date_of_birth },
  };
}

export async function resolveNationalId(
  body: Record<string, unknown>,
  update: UpdateProfilePayload,
  existing: NamedProfile,
  context: string,
): Promise<PlayerIdResult> {
  const id = update.national_rating_id;
  if (id == null) return { ok: true, verified: false };
  const unchanged = id === existing.national_rating_id;
  if (unchanged && existing.national_rating_verified)
    return { ok: true, verified: true };

  const { data, error } = await createAnonClient()
    .from("national_players")
    .select("name")
    .eq("id", id)
    .eq("country", MCF_COUNTRY)
    .maybeSingle();
  if (error) {
    return {
      ok: false,
      response: internalErrorResponse(
        `${context}: national id check failed`,
        error,
      ),
    };
  }
  if (!data) {
    if (unchanged || body.accept_unlisted_national_rating_id === true)
      return { ok: true, verified: false };
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: MCF_ID_UNLISTED,
            message: errorText("mcfUnlisted", { id }),
          },
        },
        { status: 409 },
      ),
    };
  }
  if (matchesNationalName(existing.first_name, existing.last_name, data.name))
    return { ok: true, verified: true };
  return {
    ok: false,
    response: NextResponse.json(
      {
        error: {
          code: "MCF_NAME_MISMATCH",
          message: errorText("mcfNameMismatch", {
            id,
            name: data.name,
            email: SUPPORT_EMAIL,
          }),
        },
      },
      { status: 422 },
    ),
  };
}

type PlayerIdField = "fide_id" | "national_rating_id";

const PLAYER_ID_FIELDS: readonly PlayerIdField[] = [
  "fide_id",
  "national_rating_id",
];

const PLAYER_ID_LABELS: Record<PlayerIdField, string> = {
  fide_id: "FIDE ID",
  national_rating_id: "MCF ID",
};

const PLAYER_ID_INDEXES: Record<PlayerIdField, string> = {
  fide_id: "uq_players_fide_id",
  national_rating_id: "uq_players_national_rating",
};

const PLAYER_ID_FILTERS: Record<PlayerIdField, (value: number) => string> = {
  fide_id: (value) => `and(fide_id.eq.${value},fide_rating_verified.is.true)`,
  national_rating_id: (value) =>
    `and(national_rating_country.eq.${MCF_COUNTRY},national_rating_id.eq.${value},national_rating_verified.is.true)`,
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
    .from("players")
    .select("fide_id, national_rating_id")
    .neq("id", playerId)
    .or(
      changed
        .map((field) => PLAYER_ID_FILTERS[field](update[field] as number))
        .join(","),
    );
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
