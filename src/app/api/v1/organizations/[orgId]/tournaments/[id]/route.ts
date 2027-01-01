import { createClient } from "@/services/supabase/server";
import {
  DEFAULT_AGE_CUTOFF,
  isAgeCutoff,
} from "@/lib/tournaments/age-cutoff";
import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims, hasOrgPermission } from "@/services/supabase/permission";
import { getTournamentManageData } from "@/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_data/getTournamentManageData";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import {
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import {
  EDITABLE_FIELDS,
  isChangeAllowed,
  needsPaymentCheck,
  resolveEditStage,
  type EditableField,
  type EditStage,
} from "@/lib/tournaments/edit-policy";
import {
  validatePublishable,
  type PublishableTournament,
} from "@/lib/tournaments/publish-validation";
import {
  DEFAULT_COUNTRY_CODE,
  findCountry,
  isValidRegion,
  timeZoneForRegion,
} from "@/lib/tournaments/venues";
import { revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  entryFeeInputOf,
  sameEntryFees,
  sortedEntryFees,
  type EntryFeeInput,
} from "@/lib/tournaments/entry-fees";
import {
  entryFeesErrorResponse,
  parseEntryFees,
} from "@/app/api/v1/organizations/_lib/entry-fees";
import {
  prizeCategoryInputsOf,
  samePrizeCategories,
  type PrizeCategoryInput,
  type PrizeCategoryRow,
} from "@/lib/tournaments/prizes";
import {
  parsePrizes,
  prizesErrorResponse,
} from "@/app/api/v1/organizations/_lib/prizes";
import {
  parseSchedule,
  scheduleErrorResponse,
} from "@/app/api/v1/organizations/_lib/schedule";
import { sameSchedule, type ScheduleItem } from "@/lib/tournaments/schedule";
import { hasPaidRegistration } from "@/services/payments/paid-registration";
import { withAuditContext } from "@/services/supabase/audit-context";
import type { Json, TablesUpdate } from "@/services/supabase/database";
import { errorText, refusalMessage, withRequestLocale } from "@/i18n/api-locale";
import {
  RESTRICTION_COLUMN_KEYS,
  restrictionColumnsFromInput,
} from "@/lib/tournaments/restrictions";
import { optionalText } from "@/lib/text/optional-text";
import {
  isTournamentNameTaken,
  tournamentNameTakenResponse,
} from "@/app/api/v1/organizations/_lib/tournament-name";
import {
  deadlineLateResponse,
  isDeadlineLate,
} from "@/app/api/v1/organizations/_lib/deadline-late";
import {
  FORMAT_COLUMN_KEYS,
  TIME_CONTROL_COLUMN_KEYS,
  formatColumnsFromInput,
  maxParticipantsFromInput,
  roundsFromInput,
  timeControlColumnsFromInput,
  timeControlFitsCategory,
} from "@/lib/tournaments/format";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  const result = await getTournamentManageData(orgId, id);
  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.code, message: result.message } },
      { status: result.status },
    );
  }

  return NextResponse.json({ data: result.data });
}

interface FormatInput {
  type?: string;
  system?: string;
}

interface TimeControlInput {
  base_minutes?: number;
  increment_seconds?: number;
  delay_seconds?: number;
}

type Restriction = {
  type: string;
  value?: string;
  min?: number | null;
  max?: number | null;
};

interface UpdateTournamentBody {
  name?: unknown;
  description?: unknown;
  venue_name?: unknown;
  venue_state?: unknown;
  venue_city?: unknown;
  venue_country?: unknown;
  // No `timezone`: it is derived from venue_country + venue_state, not accepted.
  format?: FormatInput;
  rounds?: unknown;
  time_control?: TimeControlInput;
  start_date?: unknown;
  end_date?: unknown;
  registration_deadline?: unknown;
  max_participants?: unknown;
  is_fide_rated?: unknown;
  is_national_rated?: unknown;
  entry_fees?: unknown;
  prizes?: unknown;
  restrictions?: Restriction[];
  age_cutoff?: unknown;
  schedule?: unknown;
}

async function resolvePermission(
  orgId: string,
): Promise<NextResponse | null> {
  const supabase = await createClient();
  const { data: org, error: orgError } = await supabase
    .from("organizations")
    .select("id, approved_at")
    .eq("id", orgId)
    .is("deleted_at", null)
    .single();

  if (orgError) {
    if (orgError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("orgNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/tournaments/[id]: orgError",
      orgError,
    );
  }

  if (org.approved_at === null) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("orgNotApproved"),
        },
      },
      { status: 403 },
    );
  }

  if (!(await hasOrgPermission(orgId, "tournament.update"))) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("updateTournamentRole"),
        },
      },
      { status: 403 },
    );
  }

  return null;
}

interface ExistingTournament extends PublishableTournament {
  id: string;
  entry_fees: EntryFeeInput[];
  schedule: ScheduleItem[];
  prizes: PrizeCategoryInput[];
  status: string;
  start_date: string;
  end_date: string;
  registration_deadline: string;
  registration_closed_at: string | null;
  timezone: string;
  venue_country: string | null;
  venue_state: string | null;
  [column: string]: unknown;
}

/**
 * Deep structural equality, used to answer "is this field actually changing?"
 * the same way the database does.
 *
 * The trigger compares with `IS DISTINCT FROM`, which on jsonb is semantic:
 * key order doesn't matter, but a key being present-vs-absent does. This walks
 * objects and arrays to match that, rather than comparing JSON.stringify output
 * — two equal jsonb values can serialise to different strings purely by key
 * order, and that would resurrect the false 409 this exists to prevent.
 */
function deepEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // Postgres has one null; a column read back as null and a patch that omits a
  // value to `undefined` mean the same thing here.
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== "object" || typeof b !== "object") return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, i) => deepEquals(item, b[i]));
  }

  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj);
  const bKeys = Object.keys(bObj);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(bObj, k) &&
      deepEquals(aObj[k], bObj[k]),
  );
}

/**
 * The fields this patch actually changes. Changed, not merely present: the
 * edit wizard can send a field at its current value, and gating on presence
 * would refuse that edit while the trigger — which compares OLD/NEW — would
 * have allowed it. Presence is the client's business; what the row ends up
 * holding is the rule.
 */
const COLUMNS_OF_FIELD: Partial<Record<EditableField, readonly string[]>> = {
  format: FORMAT_COLUMN_KEYS,
  time_control: TIME_CONTROL_COLUMN_KEYS,
  restrictions: RESTRICTION_COLUMN_KEYS,
};

function invalidFormatResponse(): NextResponse {
  return NextResponse.json(
    {
      error: { code: "VALIDATION_ERROR", message: errorText("invalidFormat") },
    },
    { status: 400 },
  );
}

function changedFields(
  existing: ExistingTournament,
  patch: Record<string, unknown>,
): EditableField[] {
  return EDITABLE_FIELDS.filter((f) => {
    const columns = COLUMNS_OF_FIELD[f];
    if (columns) {
      return columns.some(
        (c) => c in patch && !deepEquals(patch[c], existing[c]),
      );
    }
    if (!(f in patch)) return false;
    if (f === "entry_fees") {
      return !sameEntryFees(
        patch.entry_fees as EntryFeeInput[],
        existing.entry_fees,
      );
    }
    if (f === "schedule") {
      return !sameSchedule(patch.schedule as ScheduleItem[], existing.schedule);
    }
    if (f === "prizes") {
      return !samePrizeCategories(
        patch.prizes as PrizeCategoryInput[],
        existing.prizes,
      );
    }
    // An instant: the client sends `...Z`, the column reads back `...+00:00`.
    if (f === "registration_deadline") {
      const next = patch[f] as string | null;
      return (
        next == null ||
        new Date(next).getTime() !==
          new Date(existing.registration_deadline).getTime()
      );
    }
    return !deepEquals(patch[f], existing[f]);
  });
}

/**
 * Refuses a change to a field the edit policy has locked, and a decrease to
 * one it has made increase-only (the deadline once published; capacity and
 * prizes once someone has paid). Which
 * fields lock when, and why, is in src/lib/tournaments/edit-policy.ts.
 *
 * The paid-registration stage is also enforced by guard_tournament_paid_fields
 * in 0118_tournaments_functions.sql; the DB is the authority and this is the
 * readable error. The date stages live here only.
 *
 * Returns a 409 response when the edit is refused, else null.
 */
async function checkEditFreeze(
  tournamentId: string,
  existing: ExistingTournament,
  patch: Record<string, unknown>,
  changed: EditableField[],
): Promise<NextResponse | null> {
  if (changed.length === 0) return null;

  const allowedAt = (stage: EditStage) => (f: EditableField) =>
    isChangeAllowed(f, stage, existing[f], patch[f]);

  let stage = resolveEditStage({
    status: existing.status,
    startDate: existing.start_date,
    endDate: existing.end_date,
    today: getTodayInTimeZone(resolveTimeZone(existing.timezone)),
    hasPaidRegistration: false,
  });

  // Only worth a query when the dates haven't already decided, and when the
  // patch makes a change a payment would refuse (raising capacity isn't one).
  if (needsPaymentCheck(stage) && !changed.every(allowedAt("paid"))) {
    const paid = await hasPaidRegistration(tournamentId);
    if (!paid.ok) {
      return internalErrorResponse(
        "PATCH /api/v1/organizations/[orgId]/tournaments/[id]: payments",
        paid.error,
      );
    }
    if (paid.paid) stage = "paid";
  }

  const refused = changed.filter((f) => !allowedAt(stage)(f));
  if (refused.length === 0) return null;

  return NextResponse.json(
    {
      error: {
        code: "CONFLICT",
        message: refusalMessage(stage, refused),
        // The organizer needs to know WHICH fields were refused.
        details: refused,
      },
    },
    { status: 409 },
  );
}

/**
 * A published tournament has to stay publishable: an edit may not blank a
 * required field or move a date into the past. Only problems the edit
 * introduces are reported, so a listing published before a rule existed
 * (prize funding, say) can still have its description fixed without first
 * being brought up to date.
 *
 * Returns a 422 response listing what the edit broke, else null.
 */
function checkStillPublishable(
  existing: ExistingTournament,
  patch: Record<string, unknown>,
  changed: EditableField[],
): NextResponse | null {
  if (existing.status !== "published") return null;

  const merged = { ...existing, ...patch } as ExistingTournament;
  const scheduleMoves =
    !("schedule" in patch) && changed.includes("start_date");
  const options = {
    today: getTodayInTimeZone(resolveTimeZone(merged.timezone)),
    now: new Date().toISOString(),
    // A date that has already passed and isn't changing (a closed
    // registration) is not something this edit did.
    requireFutureStartDate: changed.includes("start_date"),
    requireFutureDeadline: changed.includes("registration_deadline"),
  };
  const before = new Set(validatePublishable(existing, options));
  const introduced = validatePublishable(
    { ...merged, schedule: scheduleMoves ? undefined : merged.schedule },
    options,
  ).filter((e) => !before.has(e));
  if (introduced.length === 0) return null;

  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: introduced[0],
        details: introduced,
      },
    },
    { status: 422 },
  );
}

const CAPACITY_BELOW_TAKEN = /^CAPACITY_BELOW_TAKEN: (\d+) /;

/**
 * The number of seats taken, when the update was refused for lowering capacity
 * below them; null for any other error.
 *
 * guard_tournament_seats_taken (0118_tournaments_functions.sql) raises this. There is
 * no pre-check here on purpose: the seats taken include checkout holds that
 * come and go by the minute, and only the trigger counts them under the
 * tournament row lock, so asking first would answer a different question.
 */
function seatsTakenFrom(error: {
  code?: string;
  message: string;
}): number | null {
  if (error.code !== "P0001") return null;
  const match = CAPACITY_BELOW_TAKEN.exec(error.message);
  return match ? Number(match[1]) : null;
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function emptyFieldResponse(
  key: "startDateEmpty" | "endDateEmpty" | "deadlineEmpty",
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "VALIDATION_ERROR",
        message: errorText(key),
      },
    },
    { status: 400 },
  );
}

async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string; id: string }> },
): Promise<NextResponse> {
  const { orgId, id } = await params;

  if (!UUID_RE.test(orgId)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidOrgId"),
        },
      },
      { status: 400 },
    );
  }

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidTournamentId"),
        },
      },
      { status: 400 },
    );
  }

  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const permissionError = await resolvePermission(orgId);
  if (permissionError) return permissionError;

  const supabase = await createClient();
  const { data: existing, error: tournamentError } = await supabase
    .from("tournaments")
    .select(
      // Every editable column: checkEditFreeze refuses an edit only when a
      // locked value actually changes, and checkStillPublishable validates the
      // row as it will be after the patch, so both need the current values.
      // venue_country/venue_state are also needed because the timezone is
      // derived from the pair, and a patch may only carry one half of it.
      "id, status, name, description, venue_name, venue_city, venue_state, venue_country, timezone, start_date, end_date, registration_deadline, registration_closed_at, time_control_category, rounds, format, base_minutes, increment_seconds, delay_seconds, is_fide_rated, is_national_rated, max_rating, min_age, max_age, age_cutoff, nationality, gender, max_participants, fees:tournament_entry_fees(*), schedule:tournament_schedules(title, starts_at, ends_at), prize_categories:tournament_prize_categories(id, name, sort_order, is_oku, prizes:tournament_prizes(id, placement, cash_cents, items, description))",
    )
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tournamentError) {
    if (tournamentError.code === "PGRST116") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: errorText("tournamentNotFound") } },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/tournaments/[id]: tournamentError",
      tournamentError,
    );
  }

  let body: UpdateTournamentBody;
  try {
    body = (await request.json()) as UpdateTournamentBody;
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") } },
      { status: 400 },
    );
  }

  const patch: TablesUpdate<"tournaments"> & {
    entry_fees?: EntryFeeInput[];
    schedule?: ScheduleItem[];
    prizes?: PrizeCategoryInput[];
  } = {};

  if ("name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("tournamentNameEmpty"),
          },
        },
        { status: 400 },
      );
    }
    patch.name = name;
  }

  if ("description" in body) {
    patch.description =
      typeof body.description === "string" && body.description.trim()
        ? body.description.trim()
        : null;
  }

  if ("venue_name" in body) {
    patch.venue_name = optionalText(body.venue_name);
  }

  if ("venue_state" in body) {
    patch.venue_state = optionalText(body.venue_state);
  }

  if ("venue_city" in body) {
    patch.venue_city = optionalText(body.venue_city);
  }

  // An unrecognised country — or a non-string one — falls back to the platform
  // default rather than erroring, matching create-route behaviour and the
  // column default. `.code` is already the canonical uppercase form.
  if ("venue_country" in body) {
    patch.venue_country =
      findCountry(body.venue_country)?.code ?? DEFAULT_COUNTRY_CODE;
  }

  // Moving the venue moves the timezone with it, so the two are resolved
  // together. A patch may carry only one of them — the stored value stands in
  // for the other, because the row's zone has to stay consistent with wherever
  // the venue ends up, not with whichever half the client happened to send.
  if ("venue_country" in body || "venue_state" in body) {
    const country =
      (patch.venue_country as string | undefined) ??
      existing.venue_country ??
      DEFAULT_COUNTRY_CODE;
    const state =
      "venue_state" in patch
        ? ((patch.venue_state as string | null) ?? "")
        : (existing.venue_state ?? "");

    // An empty state is a draft the organizer hasn't finished; publish catches
    // that. A state set to something the country doesn't have would silently
    // pick the wrong zone, so it is refused.
    if (state && !isValidRegion(country, state)) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("stateNotInCountry", { state }),
          },
        },
        { status: 400 },
      );
    }

    patch.timezone = timeZoneForRegion(country, state);
  }

  if ("format" in body && body.format && typeof body.format === "object") {
    const format = formatColumnsFromInput(body.format);
    if (!format) return invalidFormatResponse();
    Object.assign(patch, format);
  }

  if ("rounds" in body) {
    const rounds = roundsFromInput(body.rounds);
    if (rounds === undefined) return invalidFormatResponse();
    patch.rounds = rounds;
  }

  if (
    "time_control" in body &&
    body.time_control &&
    typeof body.time_control === "object"
  ) {
    const timeControl = timeControlColumnsFromInput(body.time_control);
    if (!timeControl) return invalidFormatResponse();
    Object.assign(patch, timeControl);
  }

  if (
    ("time_control_category" in patch || "base_minutes" in patch) &&
    !timeControlFitsCategory(
      ("time_control_category" in patch
        ? patch.time_control_category
        : existing.time_control_category) as string | null,
      Number(patch.base_minutes ?? existing.base_minutes ?? 0),
      Number(patch.increment_seconds ?? existing.increment_seconds ?? 0),
    )
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("timeControlCategory"),
        },
      },
      { status: 400 },
    );
  }

  if ("start_date" in body) {
    if (!isFilled(body.start_date)) return emptyFieldResponse("startDateEmpty");
    patch.start_date = body.start_date;
  }

  if ("end_date" in body) {
    if (!isFilled(body.end_date)) return emptyFieldResponse("endDateEmpty");
    patch.end_date = body.end_date;
  }

  if ("registration_deadline" in body) {
    if (!isFilled(body.registration_deadline)) {
      return emptyFieldResponse("deadlineEmpty");
    }
    const newDeadline = body.registration_deadline;
    patch.registration_deadline = newDeadline;

    // registration_closed_at is the effective close time, defaulted to the
    // deadline at publish. When a published tournament's deadline moves, keep
    // the close time in sync — but only if it still tracks the deadline (never
    // manually closed early). If the organizer closed early
    // (closed_at < deadline), that timestamp is intentional and irreversible,
    // so leave it. Drafts (closed_at IS NULL) get their default at publish.
    if (
      newDeadline &&
      existing.status === "published" &&
      existing.registration_closed_at != null &&
      existing.registration_deadline != null &&
      new Date(existing.registration_closed_at).getTime() ===
        new Date(existing.registration_deadline).getTime()
    ) {
      patch.registration_closed_at = newDeadline;
    }
  }

  if ("max_participants" in body) {
    const maxParticipants = maxParticipantsFromInput(body.max_participants);
    if (maxParticipants === undefined) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("maxParticipantsInvalid"),
          },
        },
        { status: 400 },
      );
    }
    patch.max_participants = maxParticipants;
  }

  if ("is_fide_rated" in body) {
    patch.is_fide_rated =
      typeof body.is_fide_rated === "boolean" ? body.is_fide_rated : false;
  }

  if ("is_national_rated" in body) {
    patch.is_national_rated =
      typeof body.is_national_rated === "boolean" ? body.is_national_rated : false;
  }

  if ("entry_fees" in body) {
    const entryFees = parseEntryFees(body.entry_fees);
    if (!entryFees.ok) return entryFees.response;
    patch.entry_fees = entryFees.fees;
  }

  if ("prizes" in body) {
    const prizes = parsePrizes(body.prizes ?? []);
    if (!prizes.ok) return prizes.response;
    patch.prizes = prizes.categories;
  }

  if ("age_cutoff" in body && !isAgeCutoff(body.age_cutoff)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidRestrictions"),
        },
      },
      { status: 400 },
    );
  }
  const ageCutoff = isAgeCutoff(body.age_cutoff)
    ? body.age_cutoff
    : (existing.age_cutoff ?? DEFAULT_AGE_CUTOFF);

  if ("restrictions" in body) {
    const restricted = restrictionColumnsFromInput(
      body.restrictions,
      ageCutoff,
    );
    if (!restricted.ok) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText(
              restricted.reason === "nationality"
                ? "invalidNationalityRestriction"
                : "invalidRestrictions",
            ),
          },
        },
        { status: 400 },
      );
    }
    Object.assign(patch, restricted.columns);
  } else if ("age_cutoff" in body && existing.age_cutoff != null) {
    patch.age_cutoff = ageCutoff;
  }

  const {
    fees: existingFees,
    prize_categories: existingPrizes,
    ...existingRow
  } = existing;
  const tournament = {
    ...existingRow,
    entry_fees: sortedEntryFees(existingFees).map(entryFeeInputOf),
    prizes: prizeCategoryInputsOf(existingPrizes as PrizeCategoryRow[]),
  } as ExistingTournament;

  const feesAfter = patch.entry_fees ?? tournament.entry_fees;
  const cutoffAfter =
    "age_cutoff" in patch ? patch.age_cutoff : tournament.age_cutoff;
  if (cutoffAfter == null && feesAfter.some((f) => f.tier === "age_based")) {
    patch.age_cutoff = ageCutoff;
  }

  if ("schedule" in body) {
    const schedule = parseSchedule(body.schedule, {
      start_date:
        patch.start_date === undefined ? existing.start_date : patch.start_date,
      end_date:
        patch.end_date === undefined ? existing.end_date : patch.end_date,
    });
    if (!schedule.ok) return schedule.response;
    patch.schedule = schedule.items;
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("noFieldsToUpdate"),
        },
      },
      { status: 400 },
    );
  }

  const changed = changedFields(tournament, patch);

  const freezeError = await checkEditFreeze(id, tournament, patch, changed);
  if (freezeError) return freezeError;

  const publishableError = checkStillPublishable(tournament, patch, changed);
  if (publishableError) return publishableError;

  const {
    entry_fees: newFees,
    schedule: newSchedule,
    prizes: newPrizes,
    ...columns
  } = patch;
  const feesChanged = changed.includes("entry_fees");
  const scheduleChanged =
    newSchedule !== undefined &&
    (["schedule", "start_date", "end_date"] as const).some((f) =>
      changed.includes(f),
    );
  const prizesChanged = changed.includes("prizes");
  const updateQuery = feesChanged || scheduleChanged || prizesChanged
    ? supabaseAdmin.rpc("update_tournament", {
        p_tournament_id: id,
        p_user_id: claims.id,
        p_columns: columns as Json,
        ...(feesChanged
          ? { p_fees: (newFees ?? []) as unknown as Json }
          : {}),
        ...(scheduleChanged ? { p_schedule: newSchedule } : {}),
        ...(prizesChanged
          ? { p_prizes: (newPrizes ?? []) as unknown as Json }
          : {}),
      })
    : Object.keys(columns).length > 0
      ? supabaseAdmin.from("tournaments").update(columns).eq("id", id)
      : supabaseAdmin.from("tournaments").select().eq("id", id);
  const { data: updated, error: updateError } = await updateQuery
    .select("id, slug, name, status, updated_at")
    .single();

  if (updateError) {
    const refused =
      entryFeesErrorResponse(updateError) ??
      scheduleErrorResponse(updateError) ??
      prizesErrorResponse(updateError);
    if (refused) return refused;
    if (updateError.message?.startsWith("REGISTRATION_DEADLINE_EARLIER")) {
      return NextResponse.json(
        {
          error: {
            code: "CONFLICT",
            message: errorText("deadlineOnlyLater"),
            details: ["registration_deadline"],
          },
        },
        { status: 409 },
      );
    }
    if (isDeadlineLate(updateError)) return deadlineLateResponse();
    if (isTournamentNameTaken(updateError)) {
      return tournamentNameTakenResponse();
    }
    const taken = seatsTakenFrom(updateError);
    if (taken !== null) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("capacityBelowTaken", { taken }),
          },
        },
        { status: 422 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/tournaments/[id]: updateError",
      updateError,
    );
  }

  // Edited details are visible on the detail page and the list (name, venue,
  // dates); bust both so changes show immediately. A draft has no slug yet, so
  // only the detail tag is skippable when slug is null.
  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  if (updated.slug) revalidateTag(tournamentTag(updated.slug), PURGE_PROFILE);

  return NextResponse.json({ data: updated }, { status: 200 });
}

export const PATCH = withRequestLocale(withAuditContext("tournament.update", handlePatch));
export const GET = withRequestLocale(handleGet);
