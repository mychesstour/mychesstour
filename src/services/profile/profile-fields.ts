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
import {
  importsRatingList,
  NATIONAL_RATING_ID_UNLISTED,
} from "@/lib/reference/national-ratings";
import type {
  NationalRatingIdChange,
  NationalRatingIdRow,
} from "@/lib/national-ratings/ids";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { supabaseAdmin } from "@/services/supabase/admin";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { apiLocale, errorText } from "@/i18n/api-locale";
import { countryName, normalizeCountryCode } from "@/lib/reference/countries";

const VALID_GENDERS = new Set<string>(["male", "female"]);

const MAX_DB_INTEGER = 2147483647;

const MAX_NATIONAL_RATING_ID_CHANGES = 20;

export const PROFILE_FIELDS_SELECT =
  "gender, nationality, fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified), ...player_details(date_of_birth, id_type)";

export interface ExistingProfileFields {
  date_of_birth: string | null;
  id_type: IdType | null;
  gender: Gender | null;
  nationality: string | null;
  fide_id: number | null;
  fide_rating_verified: boolean;
  national_rating_ids: NationalRatingIdRow[];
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

function isPositiveInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_DB_INTEGER
  );
}

function readFideId(
  value: unknown,
  confirmed: number | null | undefined,
  update: UpdateProfilePayload,
  errors: string[],
): void {
  if (value === null || isPositiveInteger(value)) {
    update.fide_id = value;
  } else {
    errors.push(
      `fide_id must be a positive integer no greater than ${MAX_DB_INTEGER} or null`,
    );
  }
  if (
    update.fide_id !== undefined &&
    confirmed != null &&
    update.fide_id !== confirmed
  ) {
    errors.push(setOnceError("fide_id"));
  }
}

function readNationalRatingIds(
  value: unknown,
  existing: NationalRatingIdRow[],
  update: UpdateProfilePayload,
  errors: string[],
): void {
  if (!Array.isArray(value) || value.length > MAX_NATIONAL_RATING_ID_CHANGES) {
    errors.push(
      `national_rating_ids must be a list of up to ${MAX_NATIONAL_RATING_ID_CHANGES} IDs`,
    );
    return;
  }
  const changes: NationalRatingIdChange[] = [];
  for (const item of value as unknown[]) {
    const entry = (item ?? {}) as Record<string, unknown>;
    const country = normalizeCountryCode(entry.country);
    const id = entry.national_rating_id;
    if (!country) {
      errors.push(
        "national_rating_ids: country must be an ISO 3166-1 alpha-2 code",
      );
    } else if (changes.some((change) => change.country === country)) {
      errors.push(`national_rating_ids: ${country} is listed twice`);
    } else if (id !== null && !isPositiveInteger(id)) {
      errors.push(
        `national_rating_ids: national_rating_id must be a positive integer no greater than ${MAX_DB_INTEGER} or null`,
      );
    } else if (
      existing.some(
        (row) =>
          row.country === country &&
          row.verified &&
          row.national_rating_id !== id,
      )
    ) {
      errors.push(setOnceError("national_rating_id"));
    } else {
      changes.push({
        country,
        national_rating_id: id,
        ...(entry.accept_unlisted === true && { accept_unlisted: true }),
      });
    }
  }
  if (changes.length > 0) update.national_rating_ids = changes;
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

  if ("fide_id" in body) {
    readFideId(
      body.fide_id,
      existing?.fide_rating_verified ? existing.fide_id : null,
      update,
      errors,
    );
  }
  if ("national_rating_ids" in body) {
    readNationalRatingIds(
      body.national_rating_ids,
      existing?.national_rating_ids ?? [],
      update,
      errors,
    );
  }

  if ("national_rating" in body) {
    errors.push(
      "national_rating is read from the federation and cannot be edited",
    );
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

export function splitProfileUpdate(
  update: UpdateProfilePayload,
  fideIdVerified: boolean,
) {
  const { fide_id, date_of_birth, gender, nationality } = update;
  return {
    players: {
      ...(gender !== undefined && { gender }),
      ...(nationality !== undefined && { nationality }),
      ...fideIdColumns(fide_id, fideIdVerified),
    },
    details: date_of_birth == null ? {} : { date_of_birth },
  };
}

export type NationalRatingIdsResult =
  | { ok: true; changes: ResolvedNationalRatingId[] }
  | { ok: false; response: NextResponse };

export interface ResolvedNationalRatingId {
  country: string;
  national_rating_id: number | null;
  verified: boolean;
}

async function resolveNationalRatingId(
  { country, national_rating_id: id, accept_unlisted }: NationalRatingIdChange,
  existing: NamedProfile,
  context: string,
): Promise<PlayerIdResult> {
  if (id === null || !importsRatingList(country))
    return { ok: true, verified: false };

  const { data, error } = await createAnonClient()
    .from("national_players")
    .select("name")
    .eq("id", id)
    .eq("country", country)
    .maybeSingle();
  if (error) {
    return {
      ok: false,
      response: internalErrorResponse(
        `${context}: national rating id check failed`,
        error,
      ),
    };
  }
  const known = { id, country: countryName(country, apiLocale()) };
  if (!data) {
    const unchanged = existing.national_rating_ids?.some(
      (row) => row.country === country && row.national_rating_id === id,
    );
    if (unchanged || accept_unlisted) return { ok: true, verified: false };
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: {
            code: NATIONAL_RATING_ID_UNLISTED,
            country,
            message: errorText("nationalRatingIdUnlisted", known),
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
          code: "NATIONAL_NAME_MISMATCH",
          message: errorText("nationalNameMismatch", {
            ...known,
            name: data.name,
            email: SUPPORT_EMAIL,
          }),
        },
      },
      { status: 422 },
    ),
  };
}

export async function resolveNationalRatingIds(
  update: UpdateProfilePayload,
  existing: NamedProfile,
  context: string,
): Promise<NationalRatingIdsResult> {
  const changes: ResolvedNationalRatingId[] = [];
  for (const change of update.national_rating_ids ?? []) {
    const { country, national_rating_id } = change;
    const saved = existing.national_rating_ids?.find(
      (row) => row.country === country,
    );
    if (saved?.verified || (!saved && national_rating_id === null)) continue;
    const result = await resolveNationalRatingId(change, existing, context);
    if (!result.ok) return result;
    if (saved?.national_rating_id !== national_rating_id || result.verified)
      changes.push({ country, national_rating_id, verified: result.verified });
  }
  return { ok: true, changes };
}

export async function saveNationalRatingIds(
  playerId: string,
  changes: ResolvedNationalRatingId[],
  context: string,
): Promise<NextResponse | null> {
  const removed = changes
    .filter(({ national_rating_id }) => national_rating_id === null)
    .map(({ country }) => country);
  if (removed.length > 0) {
    const { error } = await supabaseAdmin
      .from("player_national_rating_ids")
      .delete()
      .eq("player_id", playerId)
      .eq("verified", false)
      .in("country", removed);
    if (error) {
      return internalErrorResponse(
        `${context}: national rating id removal failed`,
        error,
      );
    }
  }

  const saved = changes.flatMap(({ country, national_rating_id, verified }) =>
    national_rating_id === null
      ? []
      : [{ player_id: playerId, country, national_rating_id, verified }],
  );
  if (saved.length === 0) return null;
  const { error } = await supabaseAdmin
    .from("player_national_rating_ids")
    .upsert(saved, { onConflict: "player_id,country" });
  if (!error) return null;
  return error.code === "23505"
    ? nationalRatingIdTakenResponse(saved.length === 1 ? saved[0] : null)
    : internalErrorResponse(
        `${context}: national rating id write failed`,
        error,
      );
}

function idTakenResponse(
  kind: "fide" | "national",
  value: number | null | undefined,
  country: string | null = null,
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "PLAYER_ID_TAKEN",
        message: errorText("playerIdTaken", {
          known: value != null ? "yes" : "no",
          kind,
          value: value != null ? String(value) : "",
          country: country ? countryName(country, apiLocale()) : "",
          email: SUPPORT_EMAIL,
        }),
      },
    },
    { status: 409 },
  );
}

function nationalRatingIdTakenResponse(
  taken: { country: string; national_rating_id: number | null } | null,
): NextResponse {
  return idTakenResponse("national", taken?.national_rating_id, taken?.country);
}

export async function checkPlayerIdsAvailable(
  playerId: string,
  update: UpdateProfilePayload,
  existing: Partial<ExistingProfileFields> | null,
  context: string,
): Promise<NextResponse | null> {
  if (update.fide_id != null && update.fide_id !== existing?.fide_id) {
    const { data, error } = await supabaseAdmin
      .from("players")
      .select("id")
      .neq("id", playerId)
      .eq("fide_id", update.fide_id)
      .eq("fide_rating_verified", true)
      .limit(1);
    if (error) {
      return internalErrorResponse(`${context}: player ID check failed`, error);
    }
    if (data.length > 0) return idTakenResponse("fide", update.fide_id);
  }

  const added = (update.national_rating_ids ?? []).filter(
    ({ country, national_rating_id }) =>
      national_rating_id !== null &&
      !existing?.national_rating_ids?.some(
        (row) =>
          row.country === country &&
          row.national_rating_id === national_rating_id,
      ),
  );
  if (added.length === 0) return null;
  const { data, error } = await supabaseAdmin
    .from("player_national_rating_ids")
    .select("country, national_rating_id")
    .neq("player_id", playerId)
    .eq("verified", true)
    .or(
      added
        .map(
          ({ country, national_rating_id }) =>
            `and(country.eq.${country},national_rating_id.eq.${national_rating_id})`,
        )
        .join(","),
    )
    .limit(1);
  if (error) {
    return internalErrorResponse(`${context}: player ID check failed`, error);
  }
  return data.length > 0 ? nationalRatingIdTakenResponse(data[0]) : null;
}

export function fideIdConflictResponse(
  error: { code?: string; message?: string; details?: string } | null,
  update: UpdateProfilePayload,
): NextResponse | null {
  if (error?.code !== "23505") return null;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  return text.includes("uq_players_fide_id")
    ? idTakenResponse("fide", update.fide_id)
    : null;
}
