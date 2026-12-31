import { createClient } from "@/services/supabase/server";
import {
  getAppPlayerId,
  getAuthClaims,
} from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { loadChargedBackIds } from "@/services/registrations/charged-back";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import {
  refundableCents,
  refundState,
  registrationRefunds,
} from "@/lib/refunds/state";
import { resolveTimeZone } from "@/lib/tournaments/datetime";
import { withAuditContext } from "@/services/supabase/audit-context";
import { listDependents } from "@/services/guardianship/dependents";
import { Constants, type Enums } from "@/services/supabase/database";
import { errorText, withRequestLocale } from "@/i18n/api-locale";
import {
  reschedulesFor,
  type RegistrationReschedule,
} from "@/services/reschedules/registrations";
import { formatOf, timeControlOf } from "@/lib/tournaments/format";

type RegistrationStatus = Enums<"registration_status">;

const VALID_STATUSES: ReadonlySet<string> = new Set(
  Constants.public.Enums.registration_status,
);

function isRegistrationStatus(value: string): value is RegistrationStatus {
  return VALID_STATUSES.has(value);
}
const VALID_SORT = new Set(["start_date", "created_at", "confirmed_at"]);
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
  time_control_category: string | null;
  rounds: number | null;
  format: string | null;
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
  status: string;
};

type RefundRow = {
  payment_id: number;
  amount_cents: number;
  note: string | null;
  created_at: string;
  checkout_refund: { processed_at: string | null; failed_at: string | null };
};

type RegistrationRow = {
  id: string;
  player_id: string | null;
  fee: { tier: string; amount_cents: number };
  status: string;
  cancellation_reason: string | null;
  created_at: string;
  confirmed_at: string | null;
  current_payment_id: number | null;
  current_payment: {
    gross_amount_cents: number;
    checkout_attempt: { payer_user_id: string | null } | null;
  } | null;
  tournaments: TournamentRow;
  refunds: RefundRow[] | null;
};

function withPayment(
  reschedule: RegistrationReschedule | null,
  payment: { refundable: boolean; paid_by_me: boolean },
) {
  return reschedule ? { ...reschedule, ...payment } : null;
}

async function paidTogether(
  rows: RegistrationRow[],
  selfPlayerId: string,
  dependentNames: Map<string, string>,
): Promise<Map<string, string[]>> {
  const paymentIds = rows
    .map((r) => r.current_payment_id)
    .filter((id): id is number => id !== null);
  if (paymentIds.length === 0) return new Map();

  const supabase = await createClient();
  const { data } = await supabase
    .from("payments")
    .select("id, checkout_attempt_id")
    .in("id", paymentIds);
  const attemptOf = new Map(
    (data ?? []).map((p) => [p.id, p.checkout_attempt_id]),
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
  // as expired rather than lingering "pending" (the gateway sends no expiry event).
  // Bulk sweep skips the per-row gateway cancel — the purchase `due` already makes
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

  const supabase = await createClient();
  let query = supabase
    .from("registrations")
    .select(
      `id, player_id, status, cancellation_reason, created_at, confirmed_at, current_payment_id,
      fee:tournament_entry_fees!registrations_tournament_id_entry_fee_id_fkey(tier, amount_cents),
      current_payment:payments!current_payment_id(gross_amount_cents, checkout_attempt:checkout_attempts!checkout_attempt_id(payer_user_id)),
      tournaments!inner (
        id, slug, name, start_date, end_date, timezone, venue_name, venue_state, time_control_category, rounds, format, base_minutes, increment_seconds, delay_seconds, status
      ),
      refunds!refunds_registration_id_fkey (payment_id, amount_cents, note, created_at, checkout_refund:checkout_refunds!checkout_refund_id(processed_at, failed_at))`,
    )
    .in("player_id", playerIds)
    // Deterministic base order so equal sort keys (e.g. same start_date) resolve
    // to a stable "most recently registered first" tiebreak. The requested sort
    // is applied in-memory below because `start_date` lives on the joined
    // tournaments table, which PostgREST cannot use to order the parent rows.
    .order("created_at", { ascending: false });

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
  const [paidWith, chargedBack, reschedules] = await Promise.all([
    paidTogether(rows, selfPlayerId, dependentNames),
    loadChargedBackIds([...new Set(rows.map((r) => r.tournaments.id))]),
    reschedulesFor(
      rows.map((r) => ({
        id: r.id,
        status: r.status,
        tournamentStatus: r.tournaments.status,
      })),
      new Date(),
    ),
  ]);

  if (chargedBack.error) {
    console.error(
      "GET /api/v1/me/registrations: failed to check chargebacks (continuing)",
      chargedBack.error,
    );
  }

  const formatted = rows.map((row) => {
    // The refunds of the entry itself: how a player follows the money the
    // cancellation email promised (#511). An extra payment's refund isn't shown.
    const refunds = registrationRefunds(row.refunds, row.current_payment_id);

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
      tier: row.fee.tier,
      entry_fee_cents:
        row.current_payment?.gross_amount_cents ?? row.fee.amount_cents,
      status: row.status,
      cancellation_reason: row.cancellation_reason,
      created_at: row.created_at,
      confirmed_at: row.confirmed_at,
      paid_with: paidWith.get(row.id) ?? [],
      reschedule: withPayment(reschedules.get(row.id) ?? null, {
        refundable:
          refundableCents(
            row.current_payment && { ...row.current_payment, refunds },
          ) > 0 &&
          !chargedBack.ids.has(row.id),
        paid_by_me:
          row.current_payment?.checkout_attempt?.payer_user_id === claims.id,
      }),
      refunds: refunds
        .filter(
          (refund) =>
            refund.checkout_refund.processed_at || !chargedBack.ids.has(row.id),
        )
        .map((refund) => ({
          state: refundState(refund.checkout_refund),
          amount_cents: refund.amount_cents,
          note: refund.note,
          created_at: refund.created_at,
          processed_at: refund.checkout_refund.processed_at,
        })),
    };
  });

  const sortKey = (item: (typeof formatted)[number]): string => {
    if (sort === "start_date") return item.tournament.start_date;
    if (sort === "confirmed_at") return item.confirmed_at ?? "";
    return item.created_at;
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
