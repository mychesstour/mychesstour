import {
  getAppPlayerId,
  getAuthClaims,
} from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { NextRequest, NextResponse } from "next/server";
import type { EntryFees } from "@/app/[locale]/tournaments/types";
import { PAYMENT_TIMEOUT_INTERVAL } from "@/services/chip/chip";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { registrationRefund, refundState } from "@/lib/refunds/state";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { withAuditContext } from "@/services/supabase/audit-context";
import { listDependents } from "@/services/guardianship/dependents";
import { Constants, type Enums } from "@/services/supabase/database";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import { reschedulesFor } from "@/services/reschedules/registrations";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";

type RegistrationStatus = Enums<"registration_status">;

const VALID_STATUSES: ReadonlySet<string> = new Set(
  Constants.public.Enums.registration_status,
);

function isRegistrationStatus(value: string): value is RegistrationStatus {
  return VALID_STATUSES.has(value);
}
const VALID_SORT = new Set(["start_date", "registered_at", "confirmed_at"]);
const VALID_ORDER = new Set(["asc", "desc"]);

type TournamentRow = {
  id: string;
  slug: string;
  name: string;
  start_date: string;
  end_date: string;
  timezone: string;
  venue_name: string;
  venue_state: string;
  format_type: string | null;
  rounds: number | null;
  pairing_system: string | null;
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
  entry_fees: EntryFees;
  status: string;
};

type RefundRow = {
  refund_amount_cents: number;
  requested_at: string;
  processed_at: string | null;
  failed_at: string | null;
};

type RegistrationRow = {
  id: string;
  player_id: string | null;
  fee_tier: string;
  status: string;
  registered_at: string;
  confirmed_at: string | null;
  current_payment_id: string | null;
  tournaments: TournamentRow;
  refunds: RefundRow[] | null;
};

async function paidTogether(
  rows: RegistrationRow[],
  selfPlayerId: string,
  dependentNames: Map<string, string>,
): Promise<Map<string, string[]>> {
  const paymentIds = rows
    .map((r) => r.current_payment_id)
    .filter((id): id is string => !!id);
  if (paymentIds.length === 0) return new Map();

  const { data } = await supabaseAdmin
    .from("payments")
    .select("id, checkout_attempt_id")
    .in("id", paymentIds);
  const attemptOf = new Map(
    ((data ?? []) as { id: string; checkout_attempt_id: string | null }[])
      .filter((p) => p.checkout_attempt_id)
      .map((p) => [p.id, p.checkout_attempt_id as string]),
  );

  const byAttempt = new Map<string, RegistrationRow[]>();
  for (const row of rows) {
    const attempt = row.current_payment_id
      ? attemptOf.get(row.current_payment_id)
      : undefined;
    if (!attempt) continue;
    byAttempt.set(attempt, [...(byAttempt.get(attempt) ?? []), row]);
  }

  const result = new Map<string, string[]>();
  for (const group of byAttempt.values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      result.set(
        row.id,
        group
          .filter((other) => other.id !== row.id)
          .map((other) =>
            other.player_id === selfPlayerId
              ? "you"
              : (dependentNames.get(other.player_id ?? "") ??
                "another player"),
          ),
      );
    }
  }
  return result;
}

async function handleGet(request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: errorText("authRequired") } },
      { status: 401 },
    );
  }

  const { searchParams } = request.nextUrl;

  const statusParam = searchParams.get("status");
  let statuses: RegistrationStatus[] | null = null;
  if (statusParam) {
    const requested = statusParam.split(",").map((s) => s.trim());
    const invalid = requested.filter((s) => !isRegistrationStatus(s));
    if (invalid.length > 0) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: `Invalid status value(s): ${invalid.join(", ")}`,
          },
        },
        { status: 400 },
      );
    }
    statuses = requested.filter(isRegistrationStatus);
  }

  const sort = searchParams.get("sort") ?? "start_date";
  if (!VALID_SORT.has(sort)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: `Invalid sort field: ${sort}`,
        },
      },
      { status: 400 },
    );
  }

  const order = searchParams.get("order") ?? "asc";
  if (!VALID_ORDER.has(order)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: `Invalid order: ${order}`,
        },
      },
      { status: 400 },
    );
  }

  // Terminalize this user's lapsed pending checkouts before listing so they show
  // as expired rather than lingering "pending" (CHIP sends no expiry event).
  // Bulk sweep skips the per-row CHIP cancel — the purchase `due` already makes
  // the link unpayable. Best-effort: never block the listing.
  const dependents = await listDependents(claims.id);
  if (!dependents.ok) {
    return internalErrorResponse(
      "GET /api/v1/me/registrations: dependents lookup failed",
      dependents.error,
    );
  }
  const dependentNames = new Map(
    dependents.data.map((d) => [d.id, `${d.first_name} ${d.last_name}`]),
  );
  const selfPlayerId = await getAppPlayerId();
  if (!selfPlayerId) {
    return internalErrorResponse(
      "GET /api/v1/me/registrations: the caller has no player row",
    );
  }
  const playerIds = [selfPlayerId, ...dependentNames.keys()];

  const expiries = await Promise.all(
    playerIds.map((playerId) =>
      supabaseAdmin.rpc("expire_stale_pending_payments", {
        p_ttl: PAYMENT_TIMEOUT_INTERVAL,
        p_player_id: playerId,
      }),
    ),
  );
  for (const { error: expireErr } of expiries) {
    if (expireErr) {
      console.warn(
        "expire_stale_pending_payments failed (continuing):",
        expireErr,
      );
    }
  }

  let query = supabaseAdmin
    .from("registrations")
    .select(
      `id, player_id, fee_tier, status, registered_at, confirmed_at, current_payment_id,
      tournaments!inner (
        id, slug, name, start_date, end_date, timezone, venue_name, venue_state, format_type, rounds, pairing_system, base_minutes, increment_seconds, delay_seconds, entry_fees, status
      ),
      refunds (refund_amount_cents, requested_at, processed_at, failed_at)`,
    )
    .in("player_id", playerIds)
    // Deterministic base order so equal sort keys (e.g. same start_date) resolve
    // to a stable "most recently registered first" tiebreak. The requested sort
    // is applied in-memory below because `start_date` lives on the joined
    // tournaments table, which PostgREST cannot use to order the parent rows.
    .order("registered_at", { ascending: false });

  if (statuses) {
    query = query.in("status", statuses);
  }

  const { data, error } = await query;

  if (error) {
    return internalErrorResponse(
      "GET /api/v1/me/registrations: error",
      error,
    );
  }

  const rows = (data ?? []) as RegistrationRow[];
  const [paidWith, reschedules] = await Promise.all([
    paidTogether(rows, selfPlayerId, dependentNames),
    reschedulesFor(
      rows.map((r) => ({
        id: r.id,
        status: r.status,
        tournamentStatus: r.tournaments.status,
      })),
      new Date(),
    ),
  ]);

  const formatted = rows.map((row) => {
    const fees = row.tournaments.entry_fees;
    let entry_fee_cents: number | null = null;
    if (fees) {
      if (row.fee_tier === "standard") {
        entry_fee_cents = fees.standard?.amount_cents ?? null;
      } else {
        const tier = fees.additional?.find((t) => t.type === row.fee_tier);
        entry_fee_cents = tier?.amount_cents ?? null;
      }
    }

    // Today only a tournament cancellation creates a refund (#477), so this is
    // how a player follows the money the cancellation email promised (#511).
    const refund = registrationRefund(row.refunds);

    const dependentName = dependentNames.get(row.player_id ?? "");

    return {
      id: row.id,
      participant:
        dependentName && row.player_id
          ? { id: row.player_id, name: dependentName }
          : null,
      tournament: {
        id: row.tournaments.id,
        slug: row.tournaments.slug,
        name: row.tournaments.name,
        start_date: row.tournaments.start_date,
        end_date: row.tournaments.end_date,
        // The venue's zone, which the player's Upcoming / Past split is judged
        // in (#619). Resolved here so the client never hands Intl a bad zone.
        timezone: resolveTimeZone(row.tournaments.timezone),
        venue_name: row.tournaments.venue_name,
        venue_state: row.tournaments.venue_state,
        format: formatOf(row.tournaments),
        time_control: timeControlOf(row.tournaments),
        status: row.tournaments.status,
      },
      fee_tier: row.fee_tier,
      entry_fee_cents,
      status: row.status,
      registered_at: row.registered_at,
      confirmed_at: row.confirmed_at,
      paid_with: paidWith.get(row.id) ?? [],
      reschedule: reschedules.get(row.id) ?? null,
      refund: refund
        ? {
            state: refundState(refund),
            amount_cents: refund.refund_amount_cents,
            requested_at: refund.requested_at,
            processed_at: refund.processed_at,
          }
        : null,
    };
  });

  const sortKey = (item: (typeof formatted)[number]): string => {
    if (sort === "start_date") return item.tournament.start_date;
    if (sort === "confirmed_at") return item.confirmed_at ?? "";
    return item.registered_at;
  };
  const direction = order === "asc" ? 1 : -1;
  // Stable sort (V8) keeps the DB tiebreak order for equal keys.
  formatted.sort((a, b) => sortKey(a).localeCompare(sortKey(b)) * direction);

  return NextResponse.json(
    { data: formatted, next_cursor: null, has_more: false },
    { status: 200 },
  );
}

export const GET = withRequestLocale(withAuditContext("payment.expire-stale", handleGet));
