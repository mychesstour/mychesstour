import { createAnonClient } from "@/services/supabase/anon";
import {
  ENTRY_FEE_COLUMNS,
  sortedEntryFees,
} from "@/lib/tournaments/entry-fees";
import { sortedPrizeCategories } from "@/lib/tournaments/prizes";
import { loadParticipantCounts } from "@/services/registrations/participant-counts";
import { NextRequest, NextResponse } from "next/server";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";
import { restrictionsOf } from "@/lib/tournaments/restrictions";
import { avatarUrl } from "@/lib/storage/avatar";

async function handleGet(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;

  // The participant count keys off the tournament UUID, which we don't have
  // until the slug resolves, so the lookup is sequential rather than parallel.
  const { data: row, error } = await createAnonClient()
    .from("tournaments")
    .select(
      `id, slug, name, description, venue_name, venue_state, venue_city, venue_country,
       timezone, start_date, end_date, registration_deadline, registration_closed_at, registration_paused,
       time_control_category, rounds, format, base_minutes, increment_seconds, delay_seconds, is_fide_rated, is_national_rated,
       max_rating, min_age, max_age, age_cutoff, nationality, gender, max_participants, status, published_at, updated_at,
       organizations!organization_id(id, name, description, avatar_path, links, email, phone),
       schedule:tournament_schedules(title, starts_at, ends_at, sort_order),
       entry_fees:tournament_entry_fees(${ENTRY_FEE_COLUMNS}),
       prizes:tournament_prize_categories(id, name, sort_order, is_oku, prizes:tournament_prizes(id, placement, cash_cents, items, description))`,
    )
    .eq("slug", slug)
    .eq("status", "published")
    .single();

  if (error) {
    if (error.code === "PGRST116") {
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
      "GET /api/v1/tournaments/[slug]: error",
      error,
    );
  }

  const t = row;

  const { counts: participantCounts } = await loadParticipantCounts([t.id]);

  const org = t.organizations;

  const data = {
    id: t.id,
    slug: t.slug,
    name: t.name,
    description: t.description,
    venue: {
      name: t.venue_name,
      state: t.venue_state,
      city: t.venue_city,
      country: t.venue_country,
    },
    timezone: resolveTimeZone(t.timezone),
    start_date: t.start_date,
    end_date: t.end_date,
    registration_deadline: t.registration_deadline,
    registration_closed_at: t.registration_closed_at,
    registration_paused: t.registration_paused ?? false,
    format: formatOf(t),
    time_control: timeControlOf(t),
    is_fide_rated: t.is_fide_rated,
    is_national_rated: t.is_national_rated,
    entry_fees: sortedEntryFees(t.entry_fees),
    prizes: sortedPrizeCategories(t.prizes),
    restrictions: restrictionsOf(t),
    age_cutoff: t.age_cutoff,
    schedule: [...(t.schedule ?? [])]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ title, starts_at, ends_at }) => ({ title, starts_at, ends_at })),
    max_participants: t.max_participants,
    current_participants: participantCounts[t.id] ?? 0,
    status: t.status,
    published_at: t.published_at,
    updated_at: t.updated_at,
    organization: org && {
      id: org.id,
      name: org.name,
      description: org.description,
      avatar_url: avatarUrl(org.avatar_path),
      links: org.links,
      email: org.email,
      phone: org.phone,
    },
  };

  return NextResponse.json({ data });
}

export const GET = withRequestLocale(handleGet);
