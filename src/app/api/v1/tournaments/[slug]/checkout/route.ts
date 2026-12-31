import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import {
  lookupAppPlayerId,
  lookupAppUserId,
} from "@/services/supabase/identity";
import { NextRequest, NextResponse } from "next/server";
import {
  incompleteProfileResponse,
  type EligibilityProfile,
  type PlayerSubject,
} from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import type { RequiredDetail } from "@/lib/profile/required-details";
import type { CheckoutResponse } from "@/app/[locale]/tournaments/[slug]/register/types";
import { registrationStatus } from "@/lib/tournaments/registration-status";
import { cancelChipPurchase } from "@/services/chip/chip";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { translatorFor } from "@/i18n/translator";
import { enforceRateLimit } from "@/services/rate-limit/limiter";
import { personName } from "@/services/organizations/invitations";
import {
  noteAuditActor,
  withAuditContext,
} from "@/services/supabase/audit-context";
import { parseCheckoutItems, type RequestedItem } from "./_lib/items";
import { checkItem, type CheckoutParticipant } from "./_lib/eligibility";
import {
  payForCheckout,
  returnPathsFor,
  type CheckoutLine,
  type ReceiptTournament,
  type StartedCheckout,
} from "./_lib/purchase";
import { requestLocale } from "@/i18n/request-locale";
import { apiLocale, errorText, withRequestLocale } from "@/i18n/api-locale";
import { hasDates, hasDeadline } from "@/lib/tournaments/scheduled";
import { ratingColumnsOf } from "@/lib/fide/rating";
import { nationalColumnsFor } from "@/lib/national-ratings/ids";
import { restrictionsOf } from "@/lib/tournaments/restrictions";
import { formatRmExact } from "@/app/[locale]/tournaments/utils";

const PROFILE_COLUMNS =
  "id, user_id, first_name, last_name, ...player_details(date_of_birth, id_last4), gender, oku_verified, fide_id, fide_rating_verified, national_rating_ids:player_national_rating_ids(country, national_rating_id, verified, current:current_national_rating(rating)), nationality, fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title)";

const RESUMABLE = new Set(["pending_payment", "cancelled"]);

interface CartItem {
  participantId: string;
  entryFeeId: number;
  feeTier: string;
  participant: CheckoutParticipant;
  name: string | null;
}

interface ExistingRegistration {
  id: string;
  player_id: string;
  status: string;
  current_payment_id: number | null;
}

interface ItemProblem {
  participant_id: string;
  code: string;
  message: string;
  status: number;
}

interface LoadedParticipant {
  participant: CheckoutParticipant;
  name: string | null;
}

function errorResponse(
  code: string,
  message: string,
  status: number,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ error: { code, message, ...extra } }, { status });
}

const validationError = (message: string) =>
  errorResponse("VALIDATION_ERROR", message, 400);
const under18Response = () =>
  errorResponse(
    "UNDER_18",
    translatorFor(apiLocale())("Validation.under18SelfAccount"),
    422,
  );
const notYourPlayerResponse = () =>
  errorResponse("FORBIDDEN", errorText("registerSelfOrDependent"), 403);
const agedOutResponse = () =>
  errorResponse("AGED_OUT", errorText("playerTurned18"), 403);
const capacityFullResponse = () =>
  errorResponse("CAPACITY_FULL", errorText("tournamentFull"), 422);
const notEnoughSpotsResponse = (spotsLeft: number, players: number) =>
  errorResponse(
    "CAPACITY_FULL",
    errorText("notEnoughSpots", { count: spotsLeft, players }),
    422,
  );
const raceResponse = () =>
  errorResponse("ALREADY_REGISTERED", errorText("registrationChanged"), 409);
const registrationPausedResponse = () =>
  errorResponse("REGISTRATION_PAUSED", errorText("registrationPaused"), 422);
const feeNotEligibleResponse = () =>
  errorResponse("FEE_NOT_ELIGIBLE", errorText("feeNotEligible"), 422);
const priceChangedResponse = (totalCents: number) =>
  errorResponse(
    "PRICE_CHANGED",
    errorText("priceChanged", {
      price: formatRmExact(totalCents, apiLocale()),
    }),
    409,
    { total_cents: totalCents, now: new Date().toISOString() },
  );

function alreadyRegisteredMessage(subject: PlayerSubject | null): string {
  return subject
    ? `${subject.name} is already registered for this tournament`
    : "You are already registered for this tournament";
}

async function problemFrom(
  participantId: string,
  response: NextResponse,
): Promise<ItemProblem> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  return {
    participant_id: participantId,
    code: body?.error?.code ?? "VALIDATION_ERROR",
    message: body?.error?.message ?? "This player can't be registered",
    status: response.status,
  };
}

function problemsResponse(
  problems: ItemProblem[],
  cartSize: number,
): NextResponse {
  if (cartSize === 1) {
    const [only] = problems;
    return errorResponse(only.code, only.message, only.status);
  }
  return errorResponse(
    "CART_INVALID",
    problems.length === 1
      ? problems[0].message
      : "Some of these players can't be registered",
    422,
    {
      items: problems.map(({ participant_id, code, message }) => ({
        participant_id,
        code,
        message,
      })),
    },
  );
}

async function resolveParticipants(
  supabase: Awaited<ReturnType<typeof createClient>>,
  selfPlayerId: string,
  items: RequestedItem[],
): Promise<
  { ok: true; ids: string[] } | { ok: false; response: NextResponse }
> {
  const ids = items.map((item) => item.participantId ?? selfPlayerId);
  if (new Set(ids).size !== ids.length) {
    return {
      ok: false,
      response: validationError(errorText("playerListedOnce")),
    };
  }

  for (const id of ids) {
    if (id === selfPlayerId) continue;
    const { data: allowed, error } = await supabase.rpc("can_act_for", {
      p_player_id: id,
    });
    if (error) {
      return {
        ok: false,
        response: internalErrorResponse(
          "POST /api/v1/tournaments/[slug]/checkout: can_act_for failed",
          error,
        ),
      };
    }
    if (allowed !== true) {
      return { ok: false, response: notYourPlayerResponse() };
    }
  }
  return { ok: true, ids };
}

async function loadParticipants(
  selfPlayerId: string,
  ids: string[],
  ratingCountry: string,
): Promise<
  | {
      ok: true;
      byId: Map<string, LoadedParticipant>;
      payerName: string | null;
    }
  | { ok: false; response: NextResponse }
> {
  const supabase = await createClient();
  const profiles = await supabase
    .from("players")
    .select(PROFILE_COLUMNS)
    .in("id", [...new Set([selfPlayerId, ...ids])]);
  const lookupError = profiles.error;
  if (lookupError) {
    return {
      ok: false,
      response: internalErrorResponse(
        "POST /api/v1/tournaments/[slug]/checkout: participant lookup failed",
        lookupError,
      ),
    };
  }

  const profileById = new Map(
    (profiles.data ?? []).map(
      ({
        fide,
        fide_player,
        national_rating_ids,
        ...p
      }): [
        string,
        EligibilityProfile & {
          id: string;
          user_id: string | null;
          first_name: string;
          last_name: string;
        },
      ] => [
        p.id,
        {
          ...p,
          ...ratingColumnsOf({ ...p, fide, fide_player }),
          ...nationalColumnsFor(national_rating_ids, ratingCountry),
        },
      ],
    ),
  );

  const byId = new Map<string, LoadedParticipant>();
  for (const id of ids) {
    const profile = profileById.get(id) ?? null;
    byId.set(id, {
      participant: {
        id,
        subject:
          id === selfPlayerId
            ? null
            : { name: profile?.first_name || "This player" },
        hasAccount: profile ? profile.user_id !== null : true,
        profile,
      },
      name: personName(profile),
    });
  }
  return {
    ok: true,
    byId,
    payerName: personName(profileById.get(selfPlayerId) ?? null),
  };
}

async function loadExisting(
  tournamentId: string,
  ids: string[],
): Promise<ExistingRegistration[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("registrations")
    .select("id, player_id, status, current_payment_id")
    .eq("tournament_id", tournamentId)
    .in("player_id", ids);
  return (data ?? []) as ExistingRegistration[];
}

interface LiveAttempt {
  id: string;
  payerUserId: string | null;
  checkoutUrl: string | null;
  unlockAt: string;
  lines: {
    registrationId: string;
    playerId: string;
    entryFeeId: number;
    feeTier: string;
  }[];
}

async function loadLiveAttempts(
  existing: ExistingRegistration[],
): Promise<LiveAttempt[]> {
  const live = existing.filter(
    (r) => r.status === "pending_payment" && r.current_payment_id,
  );
  if (live.length === 0) return [];

  const { data: current } = await supabaseAdmin
    .from("payments")
    .select("id, checkout_attempt_id")
    .in(
      "id",
      live.map((r) => r.current_payment_id as number),
    );
  const attemptOfPayment = new Map(
    (current ?? []).flatMap((p) =>
      p.checkout_attempt_id ? [[p.id, p.checkout_attempt_id] as const] : [],
    ),
  );
  const attemptIds = [...new Set(attemptOfPayment.values())];
  if (attemptIds.length === 0) return [];

  const [{ data: attempts }, { data: lines }] = await Promise.all([
    supabaseAdmin
      .from("checkout_attempts")
      .select("id, payer_user_id, checkout_url, status, due_at")
      .in("id", attemptIds),
    supabaseAdmin
      .from("payments")
      .select(
        "checkout_attempt_id, registration_id, registration:registrations!registration_id(player_id, entry_fee_id, fee:tournament_entry_fees!registrations_tournament_id_entry_fee_id_fkey(tier))",
      )
      .in("checkout_attempt_id", attemptIds),
  ]);

  return (attempts ?? [])
    .filter(
      (a) =>
        a.status === "pending" && new Date(a.due_at).getTime() > Date.now(),
    )
    .map((a) => {
      return {
        id: a.id,
        payerUserId: a.payer_user_id,
        checkoutUrl: a.checkout_url,
        unlockAt: new Date(a.due_at).toISOString(),
        lines: (lines ?? []).flatMap((l) =>
          l.checkout_attempt_id === a.id && l.registration_id
            ? [
                {
                  registrationId: l.registration_id,
                  playerId: l.registration?.player_id ?? "",
                  entryFeeId: l.registration?.entry_fee_id ?? 0,
                  feeTier: l.registration?.fee?.tier ?? "standard",
                },
              ]
            : [],
        ),
      };
    });
}

function sameCart(attempt: LiveAttempt, cart: CartItem[]): boolean {
  return (
    attempt.lines.length === cart.length &&
    cart.every((item) =>
      attempt.lines.some(
        (l) =>
          l.playerId === item.participantId && l.entryFeeId === item.entryFeeId,
      ),
    )
  );
}

function liveAttemptResponse(
  liveAttempts: LiveAttempt[],
  cart: CartItem[],
  callerId: string,
): NextResponse | null {
  for (const attempt of liveAttempts) {
    if (attempt.payerUserId && attempt.payerUserId !== callerId) {
      const covered = cart.find((item) =>
        attempt.lines.some((l) => l.playerId === item.participantId),
      );
      const who = covered?.participant.subject?.name;
      return errorResponse(
        "PAYMENT_IN_PROGRESS",
        errorText("paymentInProgressOther", {
          named: who ? "yes" : "no",
          who: who ?? "",
          until: attempt.unlockAt,
        }),
        409,
        { unlock_at: attempt.unlockAt },
      );
    }
  }

  const linked = liveAttempts.filter((a) => a.checkoutUrl);
  if (linked.length === 0) return null;

  if (linked.length === 1 && sameCart(linked[0], cart)) {
    const [attempt] = linked;
    return NextResponse.json<CheckoutResponse>(
      {
        data: {
          checkout_url: attempt.checkoutUrl as string,
          items: cart.map((item) => ({
            registration_id:
              attempt.lines.find((l) => l.playerId === item.participantId)
                ?.registrationId ?? "",
            participant_id: item.participantId,
          })),
        },
      },
      { status: 201 },
    );
  }

  const until = linked.reduce(
    (latest, a) => (a.unlockAt > latest ? a.unlockAt : latest),
    linked[0].unlockAt,
  );
  const single =
    cart.length === 1 &&
    linked.length === 1 &&
    linked[0].lines.length === 1 &&
    linked[0].lines[0].playerId === cart[0].participantId;
  return errorResponse(
    "PAYMENT_IN_PROGRESS",
    single
      ? errorText("paymentInProgressTier", {
          tier: linked[0].lines[0].feeTier,
          until,
        })
      : errorText("paymentInProgressTournament", { until }),
    409,
    { unlock_at: until },
  );
}

type StartResult =
  | { ok: true; checkout: StartedCheckout; superseded: string[] }
  | { ok: false; retry: boolean; full?: boolean; response: NextResponse };

function startError(
  error: {
    code?: string;
    message?: string;
    details?: string | null;
  },
  cart: CartItem[],
): StartResult {
  const message = error.message ?? "";
  const fail = (response: NextResponse): StartResult => ({
    ok: false,
    retry: false,
    response,
  });
  if (error.code === "23505") {
    return { ok: false, retry: true, response: raceResponse() };
  }
  if (message.startsWith("TOURNAMENT_NOT_OPEN")) {
    return fail(
      errorResponse(
        "REGISTRATION_CLOSED",
        "Registration for this tournament is closed",
        422,
      ),
    );
  }
  if (message.startsWith("REGISTRATION_PAUSED"))
    return fail(registrationPausedResponse());
  if (message.startsWith("UNDER_18")) return fail(under18Response());
  if (message.startsWith("NOT_GUARDIAN")) return fail(notYourPlayerResponse());
  if (message.startsWith("AGED_OUT")) return fail(agedOutResponse());
  if (message.startsWith("ALREADY_REGISTERED")) return fail(raceResponse());
  if (message.startsWith("PROFILE_INCOMPLETE")) {
    const { player_id, missing } = JSON.parse(error.details ?? "{}") as {
      player_id?: string;
      missing?: RequiredDetail[];
    };
    const player = cart.find((item) => item.participantId === player_id);
    return fail(
      incompleteProfileResponse(
        missing ?? [],
        player?.participant.subject ?? null,
      ),
    );
  }
  if (message.startsWith("FEE_NOT_ELIGIBLE"))
    return fail(feeNotEligibleResponse());
  if (message.startsWith("PRICE_CHANGED"))
    return fail(priceChangedResponse(Number(error.details)));
  if (message.startsWith("Tournament is full")) {
    return {
      ok: false,
      retry: false,
      full: true,
      response: capacityFullResponse(),
    };
  }
  if (message.startsWith("INVALID_CART")) {
    return fail(validationError(message.replace(/^INVALID_CART:\s*/, "")));
  }
  return fail(
    internalErrorResponse(
      "POST /api/v1/tournaments/[slug]/checkout: start_checkout failed",
      error,
    ),
  );
}

async function startCheckout(
  payerId: string,
  tournamentId: string,
  cart: CartItem[],
  shownTotalCents: number,
): Promise<StartResult> {
  const { data, error } = await supabaseAdmin.rpc("start_checkout", {
    p_payer_user_id: payerId,
    p_tournament_id: tournamentId,
    p_items: cart.map((item) => ({
      player_id: item.participantId,
      entry_fee_id: item.entryFeeId,
    })),
    p_shown_total_cents: shownTotalCents,
  });
  if (error) return startError(error, cart);

  const result = data as {
    checkout_attempt_id: string;
    total_gross_cents: number;
    due_at: string;
    superseded_purchase_ids?: string[];
    items: {
      player_id: string;
      registration_id: string;
      entry_fee_id: number;
      gross_amount_cents: number;
    }[];
  };
  const itemById = new Map(cart.map((item) => [item.participantId, item]));
  const lines: CheckoutLine[] = result.items.map((item) => ({
    registrationId: item.registration_id,
    participantId: item.player_id,
    participantName: itemById.get(item.player_id)?.name ?? null,
    feeTier: itemById.get(item.player_id)?.feeTier ?? "standard",
    grossCents: item.gross_amount_cents,
  }));
  return {
    ok: true,
    checkout: {
      attemptId: result.checkout_attempt_id,
      totalCents: result.total_gross_cents,
      dueAt: result.due_at,
      lines,
    },
    superseded: result.superseded_purchase_ids ?? [],
  };
}

async function spotsLeftFor(
  tournamentId: string,
  maxParticipants: number,
  replaced: LiveAttempt[],
): Promise<number> {
  const { data: taken, error } = await supabaseAdmin.rpc("count_taken_seats", {
    p_tournament_id: tournamentId,
  });
  if (error) {
    console.error("Checkout: counting the taken seats failed", error);
    return 0;
  }
  const freed = replaced.reduce((sum, a) => sum + a.lines.length, 0);
  return maxParticipants - taken + freed;
}

async function cancelSuperseded(purchaseIds: string[]): Promise<void> {
  await Promise.all(
    purchaseIds.map(async (id) => {
      try {
        await cancelChipPurchase(id);
      } catch (err) {
        console.warn("CHIP purchase cancel failed (continuing):", err);
      }
    }),
  );
}

async function handlePost(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;

  // getUser() rather than getAuthClaims() is deliberate here and must stay:
  // getClaims() verifies the JWT locally and so cannot see a mid-session
  // revocation (ban, logout-everywhere, password change) until the token
  // expires. This is the one path that takes money, so it pays for the
  // auth-server round trip to catch that immediately. See #363, which converted
  // every other getUser() site and explicitly exempted this one.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return errorResponse("UNAUTHORIZED", errorText("authRequired"), 401);
  }

  // users.id is the auth id; the lookup confirms the users row exists and the
  // player row is the participant when the cart names nobody else.
  const userId = await lookupAppUserId(user.id);
  const selfPlayerId = userId ? await lookupAppPlayerId(userId) : null;

  if (!userId || !selfPlayerId) {
    console.error("Checkout: authenticated session has no users row", user.id);
    return errorResponse("UNAUTHORIZED", errorText("authRequired"), 401);
  }

  // getAuthClaims() names the audit actor on every other route; skipping it
  // (above) means naming the player here, or the registration and payment
  // writes below would be audited with no actor (#470).
  noteAuditActor(userId);

  const limited = await enforceRateLimit("checkout", request, userId);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return validationError(errorText("invalidRequestBody"));
  }

  const parsed = parseCheckoutItems(body);
  if (!parsed.ok) return validationError(parsed.message);

  const resolved = await resolveParticipants(
    supabase,
    selfPlayerId,
    parsed.items,
  );
  if (!resolved.ok) return resolved.response;

  const { data: tournament, error: tErr } = await supabase
    .from("tournaments")
    .select(
      "id, name, registration_deadline, registration_closed_at, registration_paused, start_date, end_date, timezone, venue_name, venue_city, venue_state, venue_country, max_participants, max_rating, min_age, max_age, age_cutoff, nationality, gender, time_control_category, is_fide_rated, is_national_rated, entry_fees:tournament_entry_fees(*)",
    )
    .eq("slug", slug)
    .eq("status", "published")
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
    }
    return internalErrorResponse(
      "POST /api/v1/tournaments/[slug]/checkout: tErr",
      tErr,
    );
  }

  if (!hasDates(tournament) || !hasDeadline(tournament)) {
    return errorResponse("NOT_FOUND", errorText("tournamentNotFound"), 404);
  }

  const tournamentId = tournament.id as string;
  const now = new Date();

  const { isClosed, closedEarly } = registrationStatus(
    tournament.registration_closed_at,
    tournament.registration_deadline,
    now,
  );
  if (isClosed) {
    return errorResponse(
      "REGISTRATION_CLOSED",
      closedEarly
        ? "Registration has been closed by the organizer"
        : "Registration deadline has passed",
      422,
    );
  }

  const loaded = await loadParticipants(
    selfPlayerId,
    resolved.ids,
    tournament.venue_country,
  );
  if (!loaded.ok) return loaded.response;

  const checkoutTournament = {
    ...tournament,
    entry_fees: tournament.entry_fees,
    restrictions: restrictionsOf(tournament),
  };
  const cart: CartItem[] = [];
  const problems: ItemProblem[] = [];
  for (const [index, item] of parsed.items.entries()) {
    const participantId = resolved.ids[index];
    const { participant, name } = loaded.byId.get(participantId)!;
    const check = checkItem(
      checkoutTournament,
      item.entryFeeId,
      participant,
      now,
    );
    if (!check.ok) {
      problems.push(await problemFrom(participantId, check.response));
      continue;
    }
    cart.push({
      participantId,
      entryFeeId: item.entryFeeId,
      feeTier: check.feeTier,
      participant,
      name,
    });
  }
  if (problems.length > 0) {
    return problemsResponse(problems, parsed.items.length);
  }

  let lastResponse = raceResponse();
  for (let round = 0; round < 2; round++) {
    const existing = await loadExisting(tournamentId, resolved.ids);

    const blocked: ItemProblem[] = existing
      .filter((reg) => !RESUMABLE.has(reg.status))
      .map((reg) => ({
        participant_id: reg.player_id,
        code: "ALREADY_REGISTERED",
        message:
          reg.status === "confirmed"
            ? alreadyRegisteredMessage(
                loaded.byId.get(reg.player_id)?.participant.subject ?? null,
              )
            : `Cannot re-register: existing registration has status '${reg.status}'`,
        status: 409,
      }));
    if (blocked.length > 0) return problemsResponse(blocked, cart.length);

    const liveAttempts = await loadLiveAttempts(existing);
    const live = liveAttemptResponse(liveAttempts, cart, userId);
    if (live) return live;

    if (tournament.registration_paused) return registrationPausedResponse();

    const started = await startCheckout(
      userId,
      tournamentId,
      cart,
      parsed.shownTotalCents,
    );
    if (!started.ok) {
      lastResponse = started.response;
      if (started.retry) continue;
      if (started.full && cart.length > 1 && tournament.max_participants) {
        const spotsLeft = await spotsLeftFor(
          tournamentId,
          tournament.max_participants,
          liveAttempts,
        );
        if (spotsLeft > 0 && spotsLeft < cart.length) {
          return notEnoughSpotsResponse(spotsLeft, cart.length);
        }
      }
      return started.response;
    }

    await cancelSuperseded(started.superseded);

    return payForCheckout(
      started.checkout,
      returnPathsFor(slug, started.checkout.attemptId, requestLocale(request)),
      tournament as ReceiptTournament & { id: string },
      { email: user.email!, name: loaded.payerName },
    );
  }

  return lastResponse;
}

export const POST = withRequestLocale(
  withAuditContext("registration.checkout", handlePost),
);
