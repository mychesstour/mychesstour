import { createClient } from "@/services/supabase/server";
import { DEFAULT_AGE_CUTOFF, isAgeCutoff } from "@/lib/tournaments/age-cutoff";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  getAuthClaims,
  hasOrgPermission,
} from "@/services/supabase/permission";
import {
  DEFAULT_COUNTRY_CODE,
  findCountry,
  isValidRegion,
  timeZoneForRegion,
} from "@/lib/tournaments/venues";
import { optionalText } from "@/lib/text/optional-text";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { restrictionColumnsFromInput } from "@/lib/tournaments/restrictions";
import { loadParticipantCounts } from "@/services/registrations/participant-counts";
import {
  ORGANIZER_LIST_COLUMNS,
  pageForOrganizer,
  parseOrganizerListFilters,
  sortForOrganizer,
  toOrganizerTournament,
  type OrganizerTournamentPage,
} from "@/lib/tournaments/organizer-list";
import {
  parseEntryFees,
  replaceEntryFees,
} from "@/app/api/v1/organizations/_lib/entry-fees";
import {
  parseSchedule,
  replaceSchedule,
} from "@/app/api/v1/organizations/_lib/schedule";
import {
  parsePrizes,
  replacePrizes,
} from "@/app/api/v1/organizations/_lib/prizes";
import {
  formatColumnsFromInput,
  maxParticipantsFromInput,
  roundsFromInput,
  timeControlColumnsFromInput,
  timeControlFitsCategory,
} from "@/lib/tournaments/format";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

interface CreateTournamentBody {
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

async function handleGet(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;
  const refuse = (status: number, code: string, message: string) =>
    NextResponse.json({ error: { code, message } }, { status });

  if (!UUID_RE.test(orgId)) {
    return refuse(400, "VALIDATION_ERROR", errorText("invalidOrgId"));
  }
  if (!(await getAuthClaims())) {
    return refuse(401, "UNAUTHORIZED", errorText("authRequired"));
  }

  const supabase = await createClient();
  const [{ data: org, error: orgError }, canRead] = await Promise.all([
    supabase
      .from("organizations")
      .select("id, name, approved_at")
      .eq("id", orgId)
      .is("deleted_at", null)
      .maybeSingle(),
    hasOrgPermission(orgId, "tournament.read"),
  ]);
  if (orgError) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/tournaments: orgError",
      orgError,
    );
  }
  if (!org) return refuse(404, "NOT_FOUND", errorText("orgNotFound"));
  if (org.approved_at === null) {
    return refuse(403, "FORBIDDEN", errorText("orgNotApproved"));
  }
  if (!canRead) return refuse(403, "FORBIDDEN", errorText("accessDenied"));

  const { data: tournaments, error } = await supabase
    .from("tournaments")
    .select(ORGANIZER_LIST_COLUMNS)
    .eq("organization_id", orgId);
  if (error) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/tournaments: tournamentsError",
      error,
    );
  }

  const { rows, ...paging } = pageForOrganizer(
    sortForOrganizer(tournaments ?? []),
    parseOrganizerListFilters(request.nextUrl.searchParams),
  );
  const { counts, error: countsError } = await loadParticipantCounts(
    rows.filter((t) => t.status !== "cancelled").map((t) => t.id),
  );
  if (countsError) {
    return internalErrorResponse(
      "GET /api/v1/organizations/[orgId]/tournaments: countsError",
      countsError,
    );
  }

  const data: OrganizerTournamentPage = {
    organization: { id: org.id, name: org.name },
    tournaments: rows.map((t) => toOrganizerTournament(t, counts)),
    ...paging,
  };
  return NextResponse.json({ data });
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<NextResponse> {
  const { orgId } = await params;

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

  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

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
      "POST /api/v1/organizations/[orgId]/tournaments: orgError",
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

  if (!(await hasOrgPermission(orgId, "tournament.create"))) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("createTournamentRole"),
        },
      },
      { status: 403 },
    );
  }

  let body: CreateTournamentBody;
  try {
    body = (await request.json()) as CreateTournamentBody;
  } catch {
    return NextResponse.json(
      {
        error: { code: "VALIDATION_ERROR", message: errorText("invalidJson") },
      },
      { status: 400 },
    );
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("tournamentNameRequired"),
        },
      },
      { status: 400 },
    );
  }

  const description =
    typeof body.description === "string" && body.description.trim()
      ? body.description.trim()
      : null;

  const venue_name = optionalText(body.venue_name);
  const venue_state = optionalText(body.venue_state);
  const venue_city = optionalText(body.venue_city);

  // Anything off the supported picklist — including a non-string, which a
  // hand-rolled client can send — falls back to the platform default rather
  // than storing a country the payout rails can't route to. `.code` is already
  // the canonical uppercase form.
  const venue_country =
    findCountry(body.venue_country)?.code ?? DEFAULT_COUNTRY_CODE;

  // A draft can be saved from step one, before a state has been picked, so an
  // empty one is allowed here and caught at publish. A state that is set but
  // does not belong to the country is a different thing — it would silently
  // decide the wrong timezone below.
  if (venue_state && !isValidRegion(venue_country, venue_state)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("stateNotInCountry", { state: venue_state }),
        },
      },
      { status: 400 },
    );
  }

  // The venue's timezone anchors the tournament's dates and times, and is
  // derived from where the venue is rather than sent by the client — the two
  // cannot then disagree. An unset state yields the platform default until the
  // organizer picks one.
  const timezone = timeZoneForRegion(venue_country, venue_state ?? "");

  const start_date = optionalText(body.start_date);
  const end_date = optionalText(body.end_date);
  const registration_deadline = optionalText(body.registration_deadline);

  const max_participants = maxParticipantsFromInput(body.max_participants);
  if (max_participants === undefined) {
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

  const is_fide_rated =
    typeof body.is_fide_rated === "boolean" ? body.is_fide_rated : false;
  const is_national_rated =
    typeof body.is_national_rated === "boolean"
      ? body.is_national_rated
      : false;

  const format = formatColumnsFromInput(body.format ?? {});
  const rounds = roundsFromInput(body.rounds);
  const time_control = timeControlColumnsFromInput(body.time_control ?? {});
  if (!format || rounds === undefined || !time_control) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidFormat"),
        },
      },
      { status: 400 },
    );
  }
  if (
    !timeControlFitsCategory(
      format.time_control_category,
      time_control.base_minutes,
      time_control.increment_seconds,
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

  const entryFees = parseEntryFees(body.entry_fees ?? []);
  if (!entryFees.ok) return entryFees.response;

  const schedule = parseSchedule(body.schedule ?? [], { start_date, end_date });
  if (!schedule.ok) return schedule.response;

  const prizes = parsePrizes(body.prizes ?? []);
  if (!prizes.ok) return prizes.response;

  const ageCutoff = body.age_cutoff ?? DEFAULT_AGE_CUTOFF;
  if (!isAgeCutoff(ageCutoff)) {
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
  const restricted = restrictionColumnsFromInput(body.restrictions, ageCutoff);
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
  if (
    restricted.columns.age_cutoff === null &&
    entryFees.fees.some((f) => f.tier === "age_based")
  ) {
    restricted.columns.age_cutoff = ageCutoff;
  }

  const { data: tournament, error: insertError } = await supabaseAdmin
    .from("tournaments")
    .insert({
      organization_id: orgId,
      name,
      description,
      venue_name,
      venue_state,
      venue_city,
      venue_country,
      timezone,
      start_date,
      end_date,
      registration_deadline,
      ...format,
      rounds,
      ...time_control,
      is_fide_rated,
      is_national_rated,
      ...restricted.columns,
      max_participants,
      status: "draft",
    })
    .select("id, name, status, created_at")
    .single();

  if (insertError) {
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments: insertError",
      insertError,
    );
  }

  if (entryFees.fees.length > 0) {
    const feesError = await replaceEntryFees(
      tournament.id,
      claims.id,
      entryFees.fees,
      "POST /api/v1/organizations/[orgId]/tournaments: entryFeesError",
    );
    if (feesError) {
      await supabaseAdmin.from("tournaments").delete().eq("id", tournament.id);
      return feesError;
    }
  }

  if (schedule.items.length > 0) {
    const scheduleError = await replaceSchedule(
      tournament.id,
      claims.id,
      schedule.items,
      "POST /api/v1/organizations/[orgId]/tournaments: scheduleError",
    );
    if (scheduleError) {
      await supabaseAdmin.from("tournaments").delete().eq("id", tournament.id);
      return scheduleError;
    }
  }

  if (prizes.categories.length > 0) {
    const prizesError = await replacePrizes(
      tournament.id,
      claims.id,
      prizes.categories,
      "POST /api/v1/organizations/[orgId]/tournaments: prizesError",
    );
    if (prizesError) {
      await supabaseAdmin.from("tournaments").delete().eq("id", tournament.id);
      return prizesError;
    }
  }

  return NextResponse.json({ data: tournament }, { status: 201 });
}

export const GET = withRequestLocale(handleGet);

export const POST = withRequestLocale(
  withAuditContext("tournament.create", handlePost),
);
