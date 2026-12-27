import { createClient } from "@/services/supabase/server";
import type { EntryFeeTier } from "@/lib/tournaments/entry-fees";
import { supabaseAdmin } from "@/services/supabase/admin";
import {
  getAuthClaims,
  hasOrgPermission,
} from "@/services/supabase/permission";
import { ensureUniqueSlug, slugify } from "@/lib/tournaments/slugs";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import {
  getTodayInTimeZone,
  resolveTimeZone,
} from "@/lib/tournaments/datetime";
import { scheduleErrorResponse } from "@/app/api/v1/organizations/_lib/schedule";
import type { PrizeInput } from "@/lib/tournaments/prizes";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import { validatePublishable } from "@/lib/tournaments/publish-validation";
import {
  isTournamentNameTaken,
  tournamentNameTakenResponse,
} from "@/app/api/v1/organizations/_lib/tournament-name";
import {
  deadlineLateResponse,
  isDeadlineLate,
} from "@/app/api/v1/organizations/_lib/deadline-late";
import { revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import {
  internalErrorResponse,
  logInternalError,
} from "@/lib/http/internal-error";
import { withAuditContext } from "@/services/supabase/audit-context";
import { errorText, withRequestLocale } from "@/i18n/api-locale";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TournamentRow {
  id: string;
  organization_id: string;
  slug: string | null;
  name: string;
  venue_name: string | null;
  venue_state: string | null;
  venue_city: string | null;
  timezone: string;
  start_date: string | null;
  end_date: string | null;
  registration_deadline: string | null;
  time_control_category: string | null;
  rounds: number | null;
  format: string | null;
  base_minutes: number;
  max_participants: number | null;
  entry_fees: { tier: EntryFeeTier }[] | null;
  schedule: ScheduleItem[] | null;
  prizes: { prizes: PrizeInput[] }[] | null;
  status: string;
}

async function handlePost(
  _request: NextRequest,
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
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/publish: orgError",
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

  if (!(await hasOrgPermission(orgId, "tournament.publish"))) {
    return NextResponse.json(
      {
        error: {
          code: "FORBIDDEN",
          message: errorText("publishTournamentRole"),
        },
      },
      { status: 403 },
    );
  }

  const { data: tournament, error: tournamentError } = await supabase
    .from("tournaments")
    .select(
      "id, organization_id, slug, name, venue_name, venue_state, venue_city, timezone, start_date, end_date, registration_deadline, time_control_category, rounds, format, base_minutes, max_participants, status, entry_fees:tournament_entry_fees(tier), schedule:tournament_schedules(title, starts_at, ends_at), prizes:tournament_prize_categories(prizes:tournament_prizes(placement, cash_cents, items, description))",
    )
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();

  if (tournamentError) {
    if (tournamentError.code === "PGRST116") {
      return NextResponse.json(
        {
          error: {
            code: "NOT_FOUND",
            message: errorText("tournamentNotFound"),
          },
        },
        { status: 404 },
      );
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/publish: tournamentError",
      tournamentError,
    );
  }

  const t = tournament as TournamentRow;

  if (t.status !== "draft") {
    return NextResponse.json(
      {
        error: {
          code: "CONFLICT",
          message: errorText("onlyDraftPublishable"),
        },
      },
      { status: 409 },
    );
  }

  // A start date is a calendar date at the venue, so "still in the future" is
  // judged against the venue's today rather than the server's.
  const validationErrors = validatePublishable(t, {
    today: getTodayInTimeZone(resolveTimeZone(t.timezone)),
    now: new Date().toISOString(),
  });

  if (validationErrors.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: validationErrors[0],
          details: validationErrors,
        },
      },
      { status: 422 },
    );
  }

  const publishedAt = new Date().toISOString();

  // Assign the public slug on first publish (drafts have none) and keep it stable
  // on any re-publish so shared links never break. Uniqueness is enforced by the
  // tournaments_slug_key index; ensureUniqueSlug appends -2/-3… on collision.
  const slug =
    t.slug ??
    (await ensureUniqueSlug(slugify(t.name), async (candidate) => {
      const { count } = await supabaseAdmin
        .from("tournaments")
        .select("id", { count: "exact", head: true })
        .eq("slug", candidate)
        .neq("id", id);
      return (count ?? 0) > 0;
    }));

  const { data: updated, error: updateError } = await supabaseAdmin
    .from("tournaments")
    .update({
      status: "published",
      published_at: publishedAt,
      slug,
      // Registration closes at the deadline by default. This is the single
      // effective close time; the organizer can later move it earlier via
      // close-registration. (t.registration_deadline is validated above.)
      registration_closed_at: t.registration_deadline,
    })
    .eq("id", id)
    .select("id, slug, status, published_at")
    .single();

  if (updateError) {
    const refused = scheduleErrorResponse(updateError);
    if (refused) return refused;
    if (isDeadlineLate(updateError)) return deadlineLateResponse();
    if (isTournamentNameTaken(updateError)) {
      return tournamentNameTakenResponse();
    }
    return internalErrorResponse(
      "POST /api/v1/organizations/[orgId]/tournaments/[id]/publish: updateError",
      updateError,
    );
  }

  const { error: publisherError } = await supabaseAdmin
    .from("tournament_details")
    .update({ published_by: claims.id })
    .eq("tournament_id", id);
  if (publisherError) {
    logInternalError(
      `POST /api/v1/organizations/[orgId]/tournaments/[id]/publish: published_by not recorded for ${id}`,
      publisherError,
    );
  }

  // A newly published tournament enters the public list and gains a detail page;
  // bust both caches so it appears without waiting for the 1-day fallback.
  revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
  revalidateTag(tournamentTag(slug), PURGE_PROFILE);

  return NextResponse.json({ data: updated }, { status: 200 });
}

export const POST = withRequestLocale(
  withAuditContext("tournament.publish", handlePost),
);
