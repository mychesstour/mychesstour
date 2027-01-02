import type { AgeCutoff } from "@/lib/tournaments/age-cutoff";
import { sortedEntryFees, type EntryFee } from "@/lib/tournaments/entry-fees";
import { cache } from "react";
import {
  restrictionItemsOf,
  type RestrictionItem,
} from "@/lib/tournaments/restrictions";
import { createClient } from "@/services/supabase/server";
import {
  getAuthClaims,
  hasGlobalPermission,
  hasOrgPermission,
} from "@/services/supabase/permission";
import { hasPaidRegistration } from "@/services/payments/paid-registration";
import {
  loadManageReschedule,
  type ManageReschedule,
} from "@/services/reschedules/manage";
import { loadRoster, rosterDisplayName } from "@/services/registrations/roster";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";
import { refundState, type RefundState } from "@/lib/refunds/state";
import { loadChargebacks } from "@/services/chargebacks/chargebacks";
import {
  sortedPrizeCategories,
  type PrizeCategoryRow,
} from "@/lib/tournaments/prizes";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import {
  INTERNAL_ERROR_MESSAGE,
  logInternalError,
} from "@/lib/http/internal-error";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ManageParticipant {
  index: number;
  id: string;
  player_id: string | null;
  name: string;
  is_oku: boolean;
  fide_id: number | null;
  fide_rating_verified: boolean;
  rating: number | null;
  national_rating_id: number | null;
  national_rating_verified: boolean;
  tier: string;
  status: string;
  charged_back: boolean;
  registered_at: string;
}

/** A live (non-rejected) refund to one of the tournament's players. */
interface ManageRefund {
  id: number;
  registration_id: string;
  player_name: string;
  amount_cents: number;
  state: RefundState;
  paid_twice: boolean;
  note: string | null;
  created_at: string;
  /** When it cleared; set exactly when state is "refunded". */
  processed_at: string | null;
}

interface ManageChargeback {
  id: number;
  player_names: string[];
  amount_cents: number;
  status: "open" | "reversed" | "lost";
  opened_at: string;
  shortfall_cents: number;
}

interface TournamentManageData {
  tournament: {
    id: string;
    name: string;
    description: string | null;
    status: "draft" | "published" | "ongoing" | "completed" | "cancelled";
    start_date: string | null;
    end_date: string | null;
    registration_deadline: string | null;
    registration_closed_at: string | null;
    venue: {
      name: string | null;
      state: string | null;
      city?: string | null;
      /** ISO 3166-1 alpha-2 — decides the payout rails, not the clock. */
      country: string;
    };
    /** IANA timezone of the venue — the zone its dates and times are read in. */
    timezone: string;
    format: { type: string; system: string; rounds: number };
    time_control: unknown;
    is_fide_rated: boolean;
    is_national_rated: boolean;
    max_participants: number | null;
    commission_rate: number | null;
    commission_min_cents: number | null;
    entry_fees: EntryFee[];
    prizes: PrizeCategoryRow[];
    restrictions: RestrictionItem[];
    age_cutoff: AgeCutoff | null;
    schedule: ScheduleItem[];
    /** The organization that runs the tournament. */
    organization: { id: string | null; name: string | null };
    /** The nominated payout recipient, if any. See nominate_payout_beneficiary. */
    beneficiary: {
      organization_id: string;
      name: string | null;
      accepted: boolean;
    } | null;
  };
  stats: { total: number; confirmed: number; pending: number };
  /**
   * Whether a registration payment has settled, which puts the tournament in
   * the edit policy's "paid" stage. Not the same as `stats.confirmed > 0`: a
   * paid registration that was later forfeited still counts here.
   */
  hasPaidRegistration: boolean;
  participants: ManageParticipant[];
  // A cancellation request awaiting platform-admin review, if one is open.
  cancellationPending: boolean;
  reschedule: ManageReschedule | null;
  /**
   * Refunds to this tournament's players, oldest first, so the organizer can
   * see why its revenue dropped (#511). null when the viewer lacks
   * `refund.manage`, which hides the section rather than showing it empty.
   */
  refunds: ManageRefund[] | null;
  chargebacks: ManageChargeback[] | null;
}

export type TournamentManageResult =
  | { ok: true; data: TournamentManageData }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 500;
      code: string;
      message: string;
    };

type TournamentManageFailure = Extract<TournamentManageResult, { ok: false }>;

// Both the manage page and the API route surface `message`, so a database
// error is logged here and replaced with the generic text.
function internalError(
  context: string,
  cause: unknown,
): TournamentManageFailure {
  logInternalError(`Tournament manage data: ${context}`, cause);
  return {
    ok: false,
    status: 500,
    code: "INTERNAL_ERROR",
    message: INTERNAL_ERROR_MESSAGE,
  };
}

// Confirms the signed-in user may manage this org's tournaments (org approved +
// owner/admin membership). Mirrors the API route's permission gate but returns a
// typed result instead of an HTTP response so the page can consume it directly.
async function checkManageAccess(
  orgId: string,
): Promise<TournamentManageFailure | null> {
  const supabase = await createClient();
  const { data: org, error: orgError } = await supabase
    .from("organizations")
    .select("id, approved_at")
    .eq("id", orgId)
    .is("deleted_at", null)
    .single();

  if (orgError) {
    if (orgError.code === "PGRST116") {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: "Organization not found",
      };
    }
    return internalError(`failed to load organization ${orgId}`, orgError);
  }

  if (org.approved_at === null) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      message: "Organization is not approved",
    };
  }

  if (!(await hasOrgPermission(orgId, "tournament.read"))) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      message: "Access denied",
    };
  }

  return null;
}

const INVALID_TOURNAMENT_ID: TournamentManageFailure = {
  ok: false,
  status: 400,
  code: "VALIDATION_ERROR",
  message: "Invalid tournament ID",
};

const UNAUTHENTICATED: TournamentManageFailure = {
  ok: false,
  status: 401,
  code: "UNAUTHORIZED",
  message: "Authentication required",
};

// Reads everything the tournament management view needs (tournament details,
// registration stats, participant roster, refunds and chargebacks when allowed).
// Performs NO access check — callers gate first. `orgId`, when given, also
// scopes the read to that organization so an org manager can't reach another
// org's tournament by id.
async function loadTournamentManageData(
  id: string,
  orgId: string | null,
  canViewRefunds: boolean,
  canViewChargebacks: boolean,
): Promise<TournamentManageResult> {
  const supabase = await createClient();
  let query = supabase
    .from("tournaments")
    .select(
      "id, name, description, status, start_date, end_date, registration_deadline, registration_closed_at, venue_name, venue_state, venue_city, venue_country, timezone, time_control_category, rounds, format, base_minutes, increment_seconds, delay_seconds, is_fide_rated, is_national_rated, max_participants, max_rating, min_age, max_age, age_cutoff, nationality, gender, organization_id, organization:organizations!organization_id(name), details:tournament_details(commission_rate, commission_min_cents, beneficiary_organization_id, beneficiary_accepted_at, beneficiary:organizations!beneficiary_organization_id(name)), schedule:tournament_schedules(title, starts_at, ends_at, sort_order), entry_fees:tournament_entry_fees(*), prizes:tournament_prize_categories(id, name, sort_order, is_oku, prizes:tournament_prizes(id, placement, cash_cents, items, description))",
    )
    .eq("id", id);
  if (orgId) query = query.eq("organization_id", orgId);

  const { data: tournament, error: tErr } = await query.single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: "Tournament not found",
      };
    }
    return internalError(`failed to load tournament ${id}`, tErr);
  }

  const roster = await loadRoster(
    id,
    tournament.time_control_category,
    tournament.venue_country,
  );
  if (!roster.ok) {
    return internalError(
      `failed to load ${roster.context} for ${id}`,
      roster.error,
    );
  }

  const participants: ManageParticipant[] = roster.entries.map((entry) => ({
    index: entry.index,
    id: entry.registration_id,
    player_id: entry.player_id,
    name: rosterDisplayName(entry),
    is_oku: entry.is_oku,
    fide_id: entry.fide_id,
    fide_rating_verified: entry.fide_rating_verified,
    rating: entry.fide_rating,
    national_rating_id: entry.national_rating_id,
    national_rating_verified: entry.national_rating_verified,
    tier: entry.tier,
    status: entry.status,
    charged_back: entry.charged_back,
    registered_at: entry.registered_at,
  }));

  const total = roster.entries.filter((entry) => !entry.dispute_lost).length;
  const confirmed = participants.filter(
    (p) => p.status === "confirmed" && !p.charged_back,
  ).length;
  const pending = participants.filter(
    (p) => p.status === "pending_payment",
  ).length;

  // Same helper the PATCH route uses, so the edit wizard locks exactly what
  // the API would refuse.
  const paid = await hasPaidRegistration(id);
  if (!paid.ok) {
    return internalError(`failed to check payments for ${id}`, paid.error);
  }

  // Is there a cancellation request awaiting admin review? Drives the manage
  // page's "cancellation pending" banner (and hides the cancel action).
  const { count: pendingCancellationCount } = await supabase
    .from("tournament_cancellation_requests")
    .select("id", { count: "exact", head: true })
    .eq("tournament_id", id)
    .eq("status", "pending");

  const rescheduleResult = await loadManageReschedule(id);
  if ("error" in rescheduleResult) {
    return internalError(
      `failed to load reschedule requests for ${id}`,
      rescheduleResult.error,
    );
  }

  let refunds: ManageRefund[] | null = null;
  if (canViewRefunds) {
    const { data: refundRows, error: refundErr } = await supabase
      .from("refunds")
      .select(
        "id, registration_id, amount_cents, reason, note, created_at, checkout_refund:checkout_refunds!checkout_refund_id(processed_at, failed_at), registration:registrations!refunds_registration_id_fkey!inner(tournament_id, player:players!player_id(first_name, last_name))",
      )
      .eq("registration.tournament_id", id)
      .order("created_at", { ascending: true });
    if (refundErr) {
      return internalError(`failed to load refunds for ${id}`, refundErr);
    }

    const rosterNames = new Map(participants.map((p) => [p.id, p.name]));
    refunds = (refundRows ?? []).map(({ registration: { player }, ...r }) => ({
      id: r.id,
      registration_id: r.registration_id,
      player_name:
        rosterNames.get(r.registration_id) ??
        (player ? `${player.first_name} ${player.last_name}` : "Player"),
      amount_cents: r.amount_cents,
      state: refundState(r.checkout_refund),
      paid_twice: r.reason === "duplicate_payment",
      note: r.note,
      created_at: r.created_at,
      processed_at: r.checkout_refund.processed_at,
    }));
  }

  let chargebacks: ManageChargeback[] | null = null;
  if (canViewChargebacks) {
    const loaded = await loadChargebacks(id);
    if (loaded.error) {
      return internalError(
        `failed to load chargebacks for ${id}`,
        loaded.error,
      );
    }
    chargebacks = (loaded.data ?? []).map((c) => ({
      id: c.id,
      player_names: c.player_names,
      amount_cents: c.booked_cents > 0 ? c.booked_cents : c.amount_cents,
      status: c.status,
      opened_at: c.opened_at,
      shortfall_cents: c.shortfall_cents,
    }));
  }

  const details = tournament.details;

  return {
    ok: true,
    data: {
      tournament: {
        id: tournament.id,
        name: tournament.name,
        description: tournament.description ?? null,
        status:
          tournament.status as TournamentManageData["tournament"]["status"],
        start_date: tournament.start_date,
        end_date: tournament.end_date,
        registration_deadline: tournament.registration_deadline,
        registration_closed_at: tournament.registration_closed_at ?? null,
        venue: {
          name: tournament.venue_name,
          state: tournament.venue_state,
          city: tournament.venue_city,
          country: tournament.venue_country,
        },
        timezone: resolveTimeZone(tournament.timezone),
        format: formatOf(tournament),
        time_control: timeControlOf(tournament),
        is_fide_rated: tournament.is_fide_rated,
        is_national_rated: tournament.is_national_rated,
        max_participants: tournament.max_participants,
        commission_rate:
          details?.commission_rate == null
            ? null
            : Number(details.commission_rate),
        commission_min_cents: details?.commission_min_cents ?? null,
        entry_fees: sortedEntryFees(tournament.entry_fees),
        prizes: sortedPrizeCategories(tournament.prizes),
        restrictions: restrictionItemsOf(tournament),
        age_cutoff: tournament.age_cutoff,
        schedule: [...(tournament.schedule ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order)
          .map(({ title, starts_at, ends_at }) => ({
            title,
            starts_at,
            ends_at,
          })),
        organization: {
          id: tournament.organization_id,
          name: tournament.organization?.name ?? null,
        },
        beneficiary: details?.beneficiary_organization_id
          ? {
              organization_id: details.beneficiary_organization_id,
              name: details.beneficiary?.name ?? null,
              accepted: details.beneficiary_accepted_at !== null,
            }
          : null,
      },
      stats: { total, confirmed, pending },
      hasPaidRegistration: paid.paid,
      participants,
      cancellationPending: (pendingCancellationCount ?? 0) > 0,
      reschedule: rescheduleResult.data,
      refunds,
      chargebacks,
    },
  };
}

// The organizer's management view: the caller must be an owner/admin of an
// approved `orgId`, and the tournament must belong to it. Wrapped in React
// cache() so the page body and generateMetadata share a single execution per
// request, and so the API GET handler can delegate here without a self-HTTP
// round trip.
export const getTournamentManageData = cache(
  async (orgId: string, id: string): Promise<TournamentManageResult> => {
    if (!UUID_RE.test(orgId)) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Invalid organization ID",
      };
    }
    if (!UUID_RE.test(id)) return INVALID_TOURNAMENT_ID;

    const claims = await getAuthClaims();
    if (!claims) return UNAUTHENTICATED;

    const accessError = await checkManageAccess(orgId);
    if (accessError) return accessError;

    // The "Org refund managers can view tournament refunds" RLS policy's gate.
    // Owners and admins hold it today, but the role mapping is data.
    const [canViewRefunds, canViewChargebacks] = await Promise.all([
      hasOrgPermission(orgId, "refund.read"),
      hasOrgPermission(orgId, "chargeback.read"),
    ]);

    return loadTournamentManageData(
      id,
      orgId,
      canViewRefunds,
      canViewChargebacks,
    );
  },
);

// The platform admin's view of the same data: any tournament, in any status
// (draft, published, cancelled), regardless of which
// organization runs it.
// Gated on the global `platform.tournament.read` permission.
export const getAdminTournamentManageData = cache(
  async (id: string): Promise<TournamentManageResult> => {
    if (!UUID_RE.test(id)) return INVALID_TOURNAMENT_ID;

    const claims = await getAuthClaims();
    if (!claims) return UNAUTHENTICATED;

    if (!(await hasGlobalPermission("platform.tournament.read"))) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "Admin access required",
      };
    }

    const [canViewRefunds, canViewChargebacks] = await Promise.all([
      hasGlobalPermission("platform.refund.read"),
      hasGlobalPermission("platform.chargeback.read"),
    ]);
    return loadTournamentManageData(
      id,
      null,
      canViewRefunds,
      canViewChargebacks,
    );
  },
);
