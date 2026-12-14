import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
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
import { hasPaidRegistration } from "@/services/payments/paid-registration";
import { loadPrizePoolPosition } from "@/services/prizes/pool";
import { syncPrizeFundingRequests } from "@/services/prizes/funding-requests";
import type { PrizesJson } from "@/lib/tournaments/prize-funding";
import { withAuditContext } from "@/services/supabase/audit-context";
import type { Json, TablesUpdate } from "@/services/supabase/database";
import { errorText, lockMessage, withRequestLocale } from "@/i18n/api-locale";
import { normalizeRestrictions } from "@/lib/tournaments/restrictions";
import { optionalText } from "@/lib/text/optional-text";
import {
  FORMAT_COLUMN_KEYS,
  TIME_CONTROL_COLUMN_KEYS,
  formatColumnsFromInput,
  timeControlColumnsFromInput,
} from "@/lib/tournaments/format";

/** Live to the organizer: published, or published and waiting for its prize pool. */
const isOutOfDraft = (status: string) =>
  status === "published" || status === "pending_funding";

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
  rounds?: number;
}

interface TimeControlInput {
  base_minutes?: number;
  increment_seconds?: number;
  delay_seconds?: number;
}

type EntryFeesInput = {
  standard?: { amount_cents?: number };
  additional?: Json[];
};

type Restriction = {
  type: string;
  value?: string;
  min?: number | null;
  max?: number | null;
};

type PrizesInput = {
  categories?: Json[];
  special?: Json[];
};

interface UpdateTournamentBody {
  name?: unknown;
  description?: unknown;
  venue_name?: unknown;
  venue_state?: unknown;
  venue_address?: unknown;
  venue_country?: unknown;
  // No `timezone`: it is derived from venue_country + venue_state, not accepted.
  format?: FormatInput;
  time_control?: TimeControlInput;
  start_date?: unknown;
  end_date?: unknown;
  registration_deadline?: unknown;
  max_participants?: unknown;
  is_fide_rated?: unknown;
  is_mcf_rated?: unknown;
  entry_fees?: EntryFeesInput;
  prizes?: PrizesInput;
  restrictions?: Restriction[];
}

async function resolvePermission(
  orgId: string,
  userId: string,
): Promise<NextResponse | null> {
  const { data: org, error: orgError } = await supabaseAdmin
    .from("organizations")
    .select("id, approval_status")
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

  if (org.approval_status !== "approved") {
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

  const { data: membership, error: memberError } = await supabaseAdmin
    .from("organization_memberships")
    .select("roles!inner(name)")
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .single();

  if (memberError || !membership) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: errorText("accessDenied") } },
      { status: 403 },
    );
  }

  const roleName = membership.roles
    ?.name;
  if (roleName !== "owner" && roleName !== "admin") {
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
 * one it has made increase-only (capacity, once someone has paid). Which
 * fields lock when, and why, is in src/lib/tournaments/edit-policy.ts.
 *
 * The paid-registration stage is also enforced by guard_tournament_paid_fields
 * in 003_functions_triggers.sql; the DB is the authority and this is the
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
        message: lockMessage(stage),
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
  if (!isOutOfDraft(existing.status)) return null;

  const merged = { ...existing, ...patch } as ExistingTournament;
  const options = {
    today: getTodayInTimeZone(resolveTimeZone(merged.timezone)),
    now: new Date().toISOString(),
    // A date that has already passed and isn't changing (a closed
    // registration) is not something this edit did.
    requireFutureStartDate: changed.includes("start_date"),
    requireFutureDeadline: changed.includes("registration_deadline"),
  };
  const before = new Set(validatePublishable(existing, options));
  const introduced = validatePublishable(merged, options).filter(
    (e) => !before.has(e),
  );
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

/**
 * Refuses taking prize distribution away from the platform once sponsors have
 * paid into the pool: that money is held for the winners, and handing the
 * payout back to the organizer would strand it. Before anything is paid in, the
 * switch is allowed (and lists a pending tournament, which no longer needs
 * funding).
 *
 * Returns a 409 response when refused, else null.
 */
async function checkDistributionSwitch(
  tournamentId: string,
  existing: ExistingTournament,
  patch: Record<string, unknown>,
  changed: EditableField[],
): Promise<NextResponse | null> {
  if (!changed.includes("prizes")) return null;
  const before = (existing.prizes as PrizesJson | null)?.distribution;
  const after = (patch.prizes as PrizesJson | null)?.distribution;
  if (before !== "platform" || after === "platform") return null;

  const pool = await loadPrizePoolPosition(tournamentId);
  if (!pool.ok) {
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/tournaments/[id]: prize pool",
      pool.error,
    );
  }
  if (pool.position.funded_cents <= 0) return null;

  return NextResponse.json(
    {
      error: {
        code: "CONFLICT",
        message:
          errorText("sponsorsPaidPlatform"),
      },
    },
    { status: 409 },
  );
}

const CAPACITY_BELOW_TAKEN = /^CAPACITY_BELOW_TAKEN: (\d+) /;

/**
 * The number of seats taken, when the update was refused for lowering capacity
 * below them; null for any other error.
 *
 * guard_tournament_seats_taken (003_functions_triggers.sql) raises this. There is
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

const PRIZES_IN_CHECKOUT = /^PRIZES_IN_CHECKOUT: /;

/**
 * True when the update was refused for raising a platform-distributed pool's
 * prizes beyond what the funders have paid in while a player is mid-checkout
 * (guard_tournament_prizes_in_checkout, 003_functions_triggers.sql). Like the
 * capacity floor, only the trigger can answer this: it counts the live holds
 * under the tournament row lock.
 */
function isPrizesInCheckout(error: { code?: string; message: string }): boolean {
  return error.code === "P0001" && PRIZES_IN_CHECKOUT.test(error.message);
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

  const permissionError = await resolvePermission(orgId, claims.id);
  if (permissionError) return permissionError;

  const { data: existing, error: tournamentError } = await supabaseAdmin
    .from("tournaments")
    .select(
      // Every editable column: checkEditFreeze refuses an edit only when a
      // locked value actually changes, and checkStillPublishable validates the
      // row as it will be after the patch, so both need the current values.
      // venue_country/venue_state are also needed because the timezone is
      // derived from the pair, and a patch may only carry one half of it.
      "id, status, name, description, venue_name, venue_address, venue_state, venue_country, timezone, start_date, end_date, registration_deadline, registration_closed_at, format_type, rounds, pairing_system, base_minutes, increment_seconds, delay_seconds, is_fide_rated, is_mcf_rated, restrictions, entry_fees, prizes, max_participants, commission_rate",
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

  const patch: TablesUpdate<"tournaments"> = {};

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

  if ("venue_address" in body) {
    patch.venue_address = optionalText(body.venue_address);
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

  if (
    "time_control" in body &&
    body.time_control &&
    typeof body.time_control === "object"
  ) {
    const timeControl = timeControlColumnsFromInput(body.time_control);
    if (!timeControl) return invalidFormatResponse();
    Object.assign(patch, timeControl);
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
      isOutOfDraft(existing.status) &&
      existing.registration_closed_at != null &&
      existing.registration_deadline != null &&
      new Date(existing.registration_closed_at).getTime() ===
        new Date(existing.registration_deadline).getTime()
    ) {
      patch.registration_closed_at = newDeadline;
    }
  }

  if ("max_participants" in body) {
    patch.max_participants =
      typeof body.max_participants === "number" && body.max_participants >= 2
        ? body.max_participants
        : null;
  }

  if ("is_fide_rated" in body) {
    patch.is_fide_rated =
      typeof body.is_fide_rated === "boolean" ? body.is_fide_rated : false;
  }

  if ("is_mcf_rated" in body) {
    patch.is_mcf_rated =
      typeof body.is_mcf_rated === "boolean" ? body.is_mcf_rated : false;
  }

  if ("entry_fees" in body && body.entry_fees) {
    const ef = body.entry_fees;
    patch.entry_fees = {
      standard: ef.standard ?? { amount_cents: 0 },
      additional: Array.isArray(ef.additional) ? ef.additional : [],
    };
  }

  if ("prizes" in body) {
    patch.prizes =
      body.prizes &&
      (Array.isArray(body.prizes.categories) ||
        Array.isArray(body.prizes.special))
        ? body.prizes
        : null;
  }

  if ("restrictions" in body) {
    const normalized = normalizeRestrictions(body.restrictions);
    if (!normalized.ok) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: errorText("invalidNationalityRestriction"),
          },
        },
        { status: 400 },
      );
    }
    patch.restrictions = normalized.restrictions;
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

  const tournament = existing as ExistingTournament;
  const changed = changedFields(tournament, patch);

  const freezeError = await checkEditFreeze(id, tournament, patch, changed);
  if (freezeError) return freezeError;

  const publishableError = checkStillPublishable(tournament, patch, changed);
  if (publishableError) return publishableError;

  const distributionError = await checkDistributionSwitch(id, tournament, patch, changed);
  if (distributionError) return distributionError;

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("tournaments")
    .update(patch)
    .eq("id", id)
    .select("id, slug, name, status, updated_at")
    .single();

  if (updateError) {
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
    if (isPrizesInCheckout(updateError)) {
      return NextResponse.json(
        {
          error: {
            code: "CONFLICT",
            message:
              errorText("prizesCheckoutInProgress"),
            details: ["prizes"],
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/organizations/[orgId]/tournaments/[id]: updateError",
      updateError,
    );
  }

  // Each funder is asked for their share of the prizes, so a prize edit on a
  // tournament already asking for money changes what is asked: a superseded
  // link is cancelled and a fresh one sent. An edit that leaves nothing to
  // collect lists a pending tournament.
  let status = updated.status as string;
  if (changed.includes("prizes") && isOutOfDraft(tournament.status)) {
    const funding = await syncPrizeFundingRequests(id, claims.id);
    if (funding.error) {
      console.error(
        `PATCH tournament ${id}: saved, but its funding requests failed to reconcile`,
        funding.error.message,
      );
    }
    if (funding.released) status = "published";
  }

  // Edited details are visible on the detail page and the list (name, venue,
  // dates); bust both so changes show immediately. A draft has no slug yet, so
  // only the detail tag is skippable when slug is null.
  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  if (updated.slug) revalidateTag(tournamentTag(updated.slug), PURGE_PROFILE);

  return NextResponse.json({ data: { ...updated, status } }, { status: 200 });
}

export const PATCH = withRequestLocale(withAuditContext("tournament.update", handlePatch));
export const GET = withRequestLocale(handleGet);
