import { supabaseAdmin } from "@/services/supabase/admin";
import { getAuthClaims } from "@/services/supabase/permission";
import {
  DEFAULT_COUNTRY_CODE,
  findCountry,
  isValidRegion,
  timeZoneForRegion,
} from "@/lib/tournaments/venues";
import {
  PLACEHOLDER_DATE,
  PLACEHOLDER_DEADLINE,
} from "@/lib/tournaments/publish-validation";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import type { Json } from "@/services/supabase/database";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { normalizeRestrictions } from "@/lib/tournaments/restrictions";
import {
  formatColumnsFromInput,
  timeControlColumnsFromInput,
} from "@/lib/tournaments/format";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

interface CreateTournamentBody {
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
      "POST /api/v1/organizations/[orgId]/tournaments: orgError",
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
    .eq("user_id", claims.id)
    .single();

  if (memberError || !membership) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: errorText("accessDenied") } },
      { status: 403 },
    );
  }

  const roleName = membership.roles?.name;
  if (roleName !== "owner" && roleName !== "admin") {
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

  const venue_name =
    typeof body.venue_name === "string" ? body.venue_name.trim() : "";
  const venue_state =
    typeof body.venue_state === "string" ? body.venue_state.trim() : "";
  const venue_address =
    typeof body.venue_address === "string" ? body.venue_address.trim() : "";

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
  const timezone = timeZoneForRegion(venue_country, venue_state);

  const start_date =
    typeof body.start_date === "string" && body.start_date
      ? body.start_date
      : PLACEHOLDER_DATE;
  const end_date =
    typeof body.end_date === "string" && body.end_date
      ? body.end_date
      : PLACEHOLDER_DATE;
  const registration_deadline =
    typeof body.registration_deadline === "string" && body.registration_deadline
      ? body.registration_deadline
      : PLACEHOLDER_DEADLINE;

  const max_participants =
    typeof body.max_participants === "number" && body.max_participants >= 2
      ? body.max_participants
      : 2;

  const is_fide_rated =
    typeof body.is_fide_rated === "boolean" ? body.is_fide_rated : false;
  const is_mcf_rated =
    typeof body.is_mcf_rated === "boolean" ? body.is_mcf_rated : false;

  const format = formatColumnsFromInput(body.format ?? {});
  const time_control = timeControlColumnsFromInput(body.time_control ?? {});
  if (!format || !time_control) {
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

  const entry_fees: EntryFeesInput = body.entry_fees ?? {
    standard: { amount_cents: 0 },
    additional: [],
  };
  if (!entry_fees.standard) {
    entry_fees.standard = { amount_cents: 0 };
  }
  if (!entry_fees.additional) {
    entry_fees.additional = [];
  }

  const prizes =
    body.prizes &&
    (Array.isArray(body.prizes.categories) ||
      Array.isArray(body.prizes.special))
      ? body.prizes
      : null;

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
  const restrictions = normalized.restrictions;

  const { data: tournament, error: insertError } = await supabaseAdmin
    .from("tournaments")
    .insert({
      organization_id: orgId,
      name,
      description,
      venue_name,
      venue_state,
      venue_address,
      venue_country,
      timezone,
      start_date,
      end_date,
      registration_deadline,
      ...format,
      ...time_control,
      is_fide_rated,
      is_mcf_rated,
      entry_fees,
      prizes,
      restrictions,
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

  return NextResponse.json({ data: tournament }, { status: 201 });
}

export const POST = withRequestLocale(
  withAuditContext("tournament.create", handlePost),
);
