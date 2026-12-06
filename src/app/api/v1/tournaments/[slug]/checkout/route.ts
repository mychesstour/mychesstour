import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { lookupAppUserId } from "@/services/supabase/identity";
import { NextRequest, NextResponse } from "next/server";
import type { EntryFees } from "@/app/tournaments/types";
import type {
  EligibilityProfile,
  PlayerSubject,
} from "@/app/api/v1/tournaments/[slug]/registrations/validators";
import type { CheckoutResponse } from "@/app/tournaments/[slug]/register/types";
import type { AccountType } from "@/app/profile/types";
import { registrationStatus } from "@/lib/tournaments/registration-status";
import {
  cancelChipPurchase,
  PAYMENT_TIMEOUT_MINUTES,
} from "@/services/chip/chip";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { UNDER_18_SELF_ACCOUNT_MESSAGE } from "@/lib/auth/adult-age";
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

const PROFILE_COLUMNS =
  "user_id, date_of_birth, gender, oku_status, title, fide_rating, national_rating, fide_id, mcf_id, nationality";

const RESUMABLE = new Set([
  "pending_payment",
  "failed_payment",
  "cancelled_payment",
]);

interface CartItem {
  participantId: string;
  feeTier: string;
  amountCents: number;
  participant: CheckoutParticipant;
  name: string | null;
}

interface ExistingRegistration {
  id: string;
  user_id: string;
  status: string;
  fee_tier: string;
  registered_at: string;
  current_payment_id: string | null;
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
  errorResponse("UNDER_18", UNDER_18_SELF_ACCOUNT_MESSAGE, 422);
const notYourPlayerResponse = () =>
  errorResponse(
    "FORBIDDEN",
    "You can only register yourself or a player you act for",
    403,
  );
const agedOutResponse = () =>
  errorResponse(
    "AGED_OUT",
    "This player has turned 18, so you can no longer register them. Hand their record over to them in Settings, under Dependents.",
    403,
  );
const capacityFullResponse = () =>
  errorResponse("CAPACITY_FULL", "Tournament is full", 422);
const prizePoolNotFundedResponse = () =>
  errorResponse(
    "PRIZE_POOL_NOT_FUNDED",
    "Registration opens once this tournament's prize pool has been fully funded",
    422,
  );
const raceResponse = () =>
  errorResponse(
    "ALREADY_REGISTERED",
    "This registration changed while you were checking out. Please try again.",
    409,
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

function isHoldLive(registeredAt: string): boolean {
  return (
    Date.now() - new Date(registeredAt).getTime() <
    PAYMENT_TIMEOUT_MINUTES * 60_000
  );
}

function unlockAt(registeredAt: string): string {
  return new Date(
    new Date(registeredAt).getTime() + PAYMENT_TIMEOUT_MINUTES * 60_000,
  ).toISOString();
}

async function resolveParticipants(
  supabase: Awaited<ReturnType<typeof createClient>>,
  callerId: string,
  items: RequestedItem[],
): Promise<
  { ok: true; ids: string[] } | { ok: false; response: NextResponse }
> {
  const ids = items.map((item) => item.participantId ?? callerId);
  if (new Set(ids).size !== ids.length) {
    return {
      ok: false,
      response: validationError("Each player can only be listed once"),
    };
  }

  for (const id of ids) {
    if (id === callerId) continue;
    const { data: allowed, error } = await supabase.rpc("can_act_for", {
      p_user_id: id,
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
  callerId: string,
  ids: string[],
): Promise<
  | {
      ok: true;
      byId: Map<string, LoadedParticipant>;
      payerName: string | null;
    }
  | { ok: false; response: NextResponse }
> {
  const [accounts, profiles] = await Promise.all([
    supabaseAdmin
      .from("users")
      .select("id, account_type, first_name, last_name")
      .in("id", [...new Set([callerId, ...ids])]),
    supabaseAdmin
      .from("player_profiles")
      .select(PROFILE_COLUMNS)
      .in("user_id", ids),
  ]);
  const lookupError = accounts.error ?? profiles.error;
  if (lookupError) {
    return {
      ok: false,
      response: internalErrorResponse(
        "POST /api/v1/tournaments/[slug]/checkout: participant lookup failed",
        lookupError,
      ),
    };
  }

  const accountById = new Map(
    (
      (accounts.data ?? []) as {
        id: string;
        account_type: AccountType | null;
        first_name: string | null;
        last_name: string | null;
      }[]
    ).map((a) => [a.id, a]),
  );
  const profileById = new Map(
    ((profiles.data ?? []) as (EligibilityProfile & { user_id: string })[]).map(
      (p) => [p.user_id, p],
    ),
  );

  const byId = new Map<string, LoadedParticipant>();
  for (const id of ids) {
    const account = accountById.get(id) ?? null;
    byId.set(id, {
      participant: {
        id,
        subject:
          id === callerId
            ? null
            : { name: account?.first_name || "This player" },
        accountType: account?.account_type ?? null,
        profile: profileById.get(id) ?? null,
      },
      name: personName(account),
    });
  }
  return {
    ok: true,
    byId,
    payerName: personName(accountById.get(callerId) ?? null),
  };
}

async function loadExisting(
  tournamentId: string,
  ids: string[],
): Promise<ExistingRegistration[]> {
  const { data } = await supabaseAdmin
    .from("registrations")
    .select("id, user_id, status, fee_tier, registered_at, current_payment_id")
    .eq("tournament_id", tournamentId)
    .in("user_id", ids);
  return (data ?? []) as ExistingRegistration[];
}

interface LiveAttempt {
  id: string;
  payerUserId: string | null;
  checkoutUrl: string | null;
  unlockAt: string;
  lines: { registrationId: string; userId: string; feeTier: string }[];
}

interface AttemptLineRow {
  checkout_attempt_id: string;
  registration_id: string;
  fee_tier: string | null;
  registration: { user_id: string | null } | null;
}

async function loadLiveAttempts(
  existing: ExistingRegistration[],
): Promise<LiveAttempt[]> {
  const live = existing.filter(
    (r) =>
      r.status === "pending_payment" &&
      r.current_payment_id &&
      isHoldLive(r.registered_at),
  );
  if (live.length === 0) return [];

  const { data: current } = await supabaseAdmin
    .from("payments")
    .select("id, checkout_attempt_id")
    .in(
      "id",
      live.map((r) => r.current_payment_id as string),
    );
  const attemptOfPayment = new Map(
    ((current ?? []) as { id: string; checkout_attempt_id: string | null }[])
      .filter((p) => p.checkout_attempt_id)
      .map((p) => [p.id, p.checkout_attempt_id as string]),
  );
  const attemptIds = [...new Set(attemptOfPayment.values())];
  if (attemptIds.length === 0) return [];

  const [{ data: attempts }, { data: lines }] = await Promise.all([
    supabaseAdmin
      .from("checkout_attempts")
      .select("id, payer_user_id, checkout_url, status")
      .in("id", attemptIds),
    supabaseAdmin
      .from("payments")
      .select(
        "checkout_attempt_id, registration_id, fee_tier, registration:registrations!registration_id(user_id)",
      )
      .in("checkout_attempt_id", attemptIds),
  ]);

  return (
    (attempts ?? []) as {
      id: string;
      payer_user_id: string | null;
      checkout_url: string | null;
      status: string;
    }[]
  )
    .filter((a) => a.status === "pending")
    .map((a) => {
      const heldSince = live
        .filter((r) => attemptOfPayment.get(r.current_payment_id!) === a.id)
        .reduce(
          (latest, r) => (r.registered_at > latest ? r.registered_at : latest),
          "",
        );
      return {
        id: a.id,
        payerUserId: a.payer_user_id,
        checkoutUrl: a.checkout_url,
        unlockAt: unlockAt(heldSince),
        lines: ((lines ?? []) as unknown as AttemptLineRow[])
          .filter((l) => l.checkout_attempt_id === a.id)
          .map((l) => ({
            registrationId: l.registration_id,
            userId: l.registration?.user_id ?? "",
            feeTier: l.fee_tier ?? "standard",
          })),
      };
    });
}

function sameCart(attempt: LiveAttempt, cart: CartItem[]): boolean {
  return (
    attempt.lines.length === cart.length &&
    cart.every((item) =>
      attempt.lines.some(
        (l) => l.userId === item.participantId && l.feeTier === item.feeTier,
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
        attempt.lines.some((l) => l.userId === item.participantId),
      );
      const who = covered?.participant.subject?.name ?? "this player";
      return errorResponse(
        "PAYMENT_IN_PROGRESS",
        `Someone else has a payment in progress for ${who}. ` +
          `Try again after ${attempt.unlockAt} if it isn't completed.`,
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
              attempt.lines.find((l) => l.userId === item.participantId)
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
    linked[0].lines[0].userId === cart[0].participantId;
  return errorResponse(
    "PAYMENT_IN_PROGRESS",
    single
      ? `You have a payment in progress for the '${linked[0].lines[0].feeTier}' fee. ` +
          `Complete it, or wait until ${until} to choose a different tier.`
      : `You have a payment in progress for this tournament. ` +
          `Complete it, or wait until ${until} to change who's playing or their fees.`,
    409,
    { unlock_at: until },
  );
}

type StartResult =
  | { ok: true; checkout: StartedCheckout; superseded: string[] }
  | { ok: false; retry: boolean; response: NextResponse };

function startError(error: { code?: string; message?: string }): StartResult {
  const message = error.message ?? "";
  const fail = (response: NextResponse): StartResult => ({
    ok: false,
    retry: false,
    response,
  });
  if (error.code === "23505") {
    return { ok: false, retry: true, response: raceResponse() };
  }
  if (message.startsWith("PRIZE_POOL_NOT_FUNDED")) {
    return fail(prizePoolNotFundedResponse());
  }
  if (message.startsWith("UNDER_18")) return fail(under18Response());
  if (message.startsWith("NOT_GUARDIAN")) return fail(notYourPlayerResponse());
  if (message.startsWith("AGED_OUT")) return fail(agedOutResponse());
  if (message.startsWith("ALREADY_REGISTERED")) return fail(raceResponse());
  if (message.includes("Tournament is full")) {
    return fail(capacityFullResponse());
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
): Promise<StartResult> {
  const { data, error } = await supabaseAdmin.rpc("start_checkout", {
    p_payer_user_id: payerId,
    p_tournament_id: tournamentId,
    p_items: cart.map((item) => ({
      user_id: item.participantId,
      fee_tier: item.feeTier,
      amount_cents: item.amountCents,
    })),
  });
  if (error) return startError(error);

  const result = data as {
    checkout_attempt_id: string;
    total_gross_cents: number;
    superseded_purchase_ids?: string[];
    items: {
      user_id: string;
      registration_id: string;
      fee_tier: string;
      gross_amount_cents: number;
    }[];
  };
  const nameById = new Map(cart.map((item) => [item.participantId, item.name]));
  const lines: CheckoutLine[] = result.items.map((item) => ({
    registrationId: item.registration_id,
    participantId: item.user_id,
    participantName: nameById.get(item.user_id) ?? null,
    feeTier: item.fee_tier,
    grossCents: item.gross_amount_cents,
  }));
  return {
    ok: true,
    checkout: {
      attemptId: result.checkout_attempt_id,
      totalCents: result.total_gross_cents,
      lines,
    },
    superseded: result.superseded_purchase_ids ?? [],
  };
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
    return errorResponse("UNAUTHORIZED", "Authentication required", 401);
  }

  // getUser() returns an AUTH id. Every table below keys off public.users.id, so
  // it has to be resolved through users.auth_user_id first (#501). The two hold
  // the same value for self-signup accounts, which is exactly why using the raw
  // auth id here would keep working right up until it silently didn't.
  const userId = await lookupAppUserId(user.id);

  if (!userId) {
    console.error("Checkout: authenticated session has no users row", user.id);
    return errorResponse("UNAUTHORIZED", "Authentication required", 401);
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
    return validationError("Invalid request body");
  }

  const parsed = parseCheckoutItems(body);
  if (!parsed.ok) return validationError(parsed.message);

  const resolved = await resolveParticipants(supabase, userId, parsed.items);
  if (!resolved.ok) return resolved.response;

  const { data: tournament, error: tErr } = await supabaseAdmin
    .from("tournaments")
    .select(
      "id, name, entry_fees, prizes, max_participants, registration_deadline, registration_closed_at, start_date, end_date, timezone, venue_name, venue_address, venue_state, restrictions, format, is_fide_rated, is_mcf_rated",
    )
    .eq("slug", slug)
    .eq("status", "published")
    .single();

  if (tErr) {
    if (tErr.code === "PGRST116") {
      return errorResponse("NOT_FOUND", "Tournament not found", 404);
    }
    return internalErrorResponse(
      "POST /api/v1/tournaments/[slug]/checkout: tErr",
      tErr,
    );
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

  if (
    (tournament.prizes as { distribution?: string } | null)?.distribution ===
    "platform"
  ) {
    const { data: blocked, error: poolError } = await supabaseAdmin.rpc(
      "prize_pool_blocks_registration",
      { p_tournament_id: tournamentId },
    );
    if (poolError) {
      return internalErrorResponse(
        "POST /api/v1/tournaments/[slug]/checkout: prize pool check failed",
        poolError,
      );
    }
    if (blocked === true) return prizePoolNotFundedResponse();
  }

  const loaded = await loadParticipants(userId, resolved.ids);
  if (!loaded.ok) return loaded.response;

  const checkoutTournament = {
    ...tournament,
    entry_fees: tournament.entry_fees as EntryFees,
  };
  const cart: CartItem[] = [];
  const problems: ItemProblem[] = [];
  for (const [index, item] of parsed.items.entries()) {
    const participantId = resolved.ids[index];
    const { participant, name } = loaded.byId.get(participantId)!;
    const check = checkItem(checkoutTournament, item.feeTier, participant, now);
    if (!check.ok) {
      problems.push(await problemFrom(participantId, check.response));
      continue;
    }
    cart.push({
      participantId,
      feeTier: item.feeTier,
      amountCents: check.amountCents,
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
        participant_id: reg.user_id,
        code: "ALREADY_REGISTERED",
        message:
          reg.status === "confirmed"
            ? alreadyRegisteredMessage(
                loaded.byId.get(reg.user_id)?.participant.subject ?? null,
              )
            : `Cannot re-register: existing registration has status '${reg.status}'`,
        status: 409,
      }));
    if (blocked.length > 0) return problemsResponse(blocked, cart.length);

    const live = liveAttemptResponse(
      await loadLiveAttempts(existing),
      cart,
      userId,
    );
    if (live) return live;

    const started = await startCheckout(userId, tournamentId, cart);
    if (!started.ok) {
      lastResponse = started.response;
      if (started.retry) continue;
      return started.response;
    }

    await cancelSuperseded(started.superseded);

    return payForCheckout(
      started.checkout,
      returnPathsFor(slug, started.checkout.attemptId),
      tournament as ReceiptTournament,
      { email: user.email!, name: loaded.payerName },
    );
  }

  return lastResponse;
}

export const POST = withAuditContext("registration.checkout", handlePost);
