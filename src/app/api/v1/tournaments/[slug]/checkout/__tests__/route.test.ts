import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAfterCallbacks } from "@/test/after";
import { NextRequest } from "next/server";

type Call = [string, ...unknown[]];
type Result = { data?: unknown; error?: unknown };

const {
  db,
  mockFrom,
  mockRpc,
  mockGetUser,
  mockSessionRpc,
  mockCreateChipPurchase,
  mockCancelChipPurchase,
  mockNotifyConfirmed,
} = vi.hoisted(() => {
  const db = {
    handlers: {} as Record<string, (calls: Call[]) => Result>,
    log: [] as { table: string; calls: Call[] }[],
  };

  function builder(table: string) {
    const calls: Call[] = [];
    db.log.push({ table, calls });
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "neq", "order", "single", "maybeSingle", "update"]) {
      b[m] = (...args: unknown[]) => {
        calls.push([m, ...args]);
        return b;
      };
    }
    b.then = (ok: (v: unknown) => unknown, err?: (r: unknown) => unknown) =>
      Promise.resolve((db.handlers[table] ?? (() => ({ data: null, error: null })))(calls)).then(
        ok,
        err,
      );
    return b;
  }

  return {
    db,
    mockFrom: vi.fn(builder),
    mockRpc: vi.fn(),
    mockGetUser: vi.fn(),
    mockSessionRpc: vi.fn(),
    mockCreateChipPurchase: vi.fn(),
    mockCancelChipPurchase: vi.fn(),
    mockNotifyConfirmed: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
    rpc: mockSessionRpc,
  }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    getAll: vi.fn().mockReturnValue([]),
    set: vi.fn(),
  }),
}));

vi.mock("@/services/registrations/notify", () => ({
  notifyRegistrationConfirmed: mockNotifyConfirmed,
}));

vi.mock("@/services/chip/chip", () => ({
  createChipPurchase: mockCreateChipPurchase,
  cancelChipPurchase: mockCancelChipPurchase,
  PAYMENT_TIMEOUT_MINUTES: 10,
}));

import { POST } from "../route";
import { chipReceiptNotes } from "../_lib/purchase";
import { lookupAppUserId } from "@/services/supabase/identity";
import { appIdFor } from "@/test/identity";
import { hitWindow } from "@/services/rate-limit/window";
import { withAuditHeaders } from "@/services/supabase/audit-context";

const mockLookupAppUserId = vi.mocked(lookupAppUserId);

const AUTH_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ME = appIdFor(AUTH_ID);
const KAI = "bbbbbbbb-0000-4000-8000-00000000000a";
const LIA = "bbbbbbbb-0000-4000-8000-00000000000b";
const SLUG = "test-open";
const TOURNAMENT_ID = "00000000-0000-0000-0000-000000000001";
const ATTEMPT_ID = "cccccccc-0000-0000-0000-000000000001";
const RECENT = new Date(Date.now() - 60_000).toISOString();
const OLD = new Date(Date.now() - 60 * 60_000).toISOString();

interface Person {
  id: string;
  account_type: "self" | "managed";
  first_name: string | null;
  last_name: string | null;
  profile?: Record<string, unknown> | null;
}

let tournament: Record<string, unknown>;
let people: Person[];
let existing: Record<string, unknown>[];
let currentPayments: Record<string, unknown>[];
let attempts: Record<string, unknown>[];
let attemptLines: Record<string, unknown>[];
let actsFor: Set<string>;

function makeTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: TOURNAMENT_ID,
    name: "Test Open",
    entry_fees: {
      standard: { amount_cents: 5000 },
      additional: [
        { type: "early_bird", amount_cents: 3000 },
        { type: "junior", amount_cents: 2000, age_max: 18 },
        { type: "titled", amount_cents: 0 },
        { type: "expired", amount_cents: 1000, valid_until: "2020-01-01T00:00:00Z" },
      ],
    },
    prizes: null,
    max_participants: 100,
    registration_deadline: "2099-12-31T23:59:59Z",
    registration_closed_at: null,
    start_date: "2027-06-01",
    end_date: "2027-06-02",
    timezone: "Asia/Kuala_Lumpur",
    venue_name: "Dewan Orang Ramai",
    venue_address: "Jalan Sultan Idris, 30000 Ipoh",
    venue_state: "Perak",
    restrictions: null,
    format: { type: "rapid" },
    is_fide_rated: false,
    is_mcf_rated: false,
    ...overrides,
  };
}

function has(calls: Call[], method: string, ...args: unknown[]): boolean {
  return calls.some(
    (c) => c[0] === method && args.every((a, i) => JSON.stringify(c[i + 1]) === JSON.stringify(a)),
  );
}

function rpcCalls(name: string): Record<string, unknown>[] {
  return mockRpc.mock.calls.filter(([fn]) => fn === name).map(([, args]) => args);
}

function gross(amount: number) {
  return amount + 300;
}

function started(items: { user_id: string; fee_tier: string; amount_cents: number }[], extra: Record<string, unknown> = {}) {
  const lines = items.map((item) => ({
    user_id: item.user_id,
    registration_id: `reg-${item.user_id}`,
    payment_id: `pay-${item.user_id}`,
    fee_tier: item.fee_tier,
    gross_amount_cents: item.amount_cents === 0 ? 0 : gross(item.amount_cents),
  }));
  return {
    data: {
      checkout_attempt_id: ATTEMPT_ID,
      total_gross_cents: lines.reduce((s, l) => s + l.gross_amount_cents, 0),
      superseded_purchase_ids: [],
      items: lines,
      ...extra,
    },
    error: null,
  };
}

function rpcDefaults(overrides: Record<string, (args: Record<string, unknown>) => Result> = {}) {
  mockRpc.mockImplementation((name: string, args: Record<string, unknown>) => {
    if (overrides[name]) return Promise.resolve(overrides[name](args));
    if (name === "start_checkout") {
      return Promise.resolve(
        started(args.p_items as { user_id: string; fee_tier: string; amount_cents: number }[]),
      );
    }
    if (name === "settle_checkout_attempt") {
      return Promise.resolve({ data: { newly_confirmed: [] }, error: null });
    }
    if (name === "prize_pool_blocks_registration") return Promise.resolve({ data: false, error: null });
    return Promise.resolve({ data: null, error: null });
  });
}

function request(body: unknown = { fee_tier: "standard" }, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/v1/tournaments/${SLUG}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function checkout(body?: unknown, headers?: Record<string, string>) {
  return POST(request(body, headers), { params: Promise.resolve({ slug: SLUG }) });
}

function liveAttempt({
  participants,
  payer = ME,
  url = "https://pay.example/live",
  tiers,
  registeredAt = RECENT,
}: {
  participants: string[];
  payer?: string;
  url?: string | null;
  tiers?: string[];
  registeredAt?: string;
}) {
  existing = participants.map((id) => ({
    id: `reg-${id}`,
    user_id: id,
    status: "pending_payment",
    fee_tier: "standard",
    registered_at: registeredAt,
    current_payment_id: `live-pay-${id}`,
  }));
  currentPayments = participants.map((id) => ({ id: `live-pay-${id}`, checkout_attempt_id: "live-attempt" }));
  attempts = [{ id: "live-attempt", payer_user_id: payer, checkout_url: url, status: "pending" }];
  attemptLines = participants.map((id, i) => ({
    checkout_attempt_id: "live-attempt",
    registration_id: `reg-${id}`,
    fee_tier: tiers?.[i] ?? "standard",
    registration: { user_id: id },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  db.log.length = 0;
  tournament = makeTournament();
  people = [
    { id: ME, account_type: "self", first_name: "Pat", last_name: "Player", profile: { user_id: ME, date_of_birth: "1990-01-01", gender: "male" } },
    { id: KAI, account_type: "managed", first_name: "Kai", last_name: "Kid", profile: { user_id: KAI, date_of_birth: "2016-01-01", gender: "male" } },
    { id: LIA, account_type: "managed", first_name: "Lia", last_name: "Kid", profile: { user_id: LIA, date_of_birth: "2017-01-01", gender: "female" } },
  ];
  existing = [];
  currentPayments = [];
  attempts = [];
  attemptLines = [];
  actsFor = new Set([KAI, LIA]);

  db.handlers = {
    tournaments: () => ({ data: tournament, error: null }),
    users: (calls) => {
      const ids = (calls.find((c) => c[0] === "in")?.[2] as string[]) ?? [];
      return {
        data: people
          .filter((p) => ids.includes(p.id))
          .map(({ id, account_type, first_name, last_name }) => ({ id, account_type, first_name, last_name })),
        error: null,
      };
    },
    player_profiles: (calls) => {
      const ids = (calls.find((c) => c[0] === "in")?.[2] as string[]) ?? [];
      return {
        data: people.filter((p) => ids.includes(p.id) && p.profile).map((p) => p.profile),
        error: null,
      };
    },
    registrations: () => ({ data: existing, error: null }),
    payments: (calls) =>
      has(calls, "in", "checkout_attempt_id")
        ? { data: attemptLines, error: null }
        : calls.some((c) => c[0] === "in" && c[1] === "checkout_attempt_id")
          ? { data: attemptLines, error: null }
          : { data: currentPayments, error: null },
    checkout_attempts: (calls) =>
      calls.some((c) => c[0] === "update") ? { data: null, error: null } : { data: attempts, error: null },
  };

  mockGetUser.mockResolvedValue({ data: { user: { id: AUTH_ID, email: "p@example.com" } }, error: null });
  mockSessionRpc.mockImplementation((_name: string, args: { p_user_id: string }) =>
    Promise.resolve({ data: actsFor.has(args.p_user_id), error: null }),
  );
  rpcDefaults();
  mockCreateChipPurchase.mockResolvedValue({ id: "chip-purchase-1", checkout_url: "https://pay.example/checkout" });
  mockCancelChipPurchase.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkout — one player", () => {
  it("starts a checkout for the caller and sends them to CHIP", async () => {
    const res = await checkout();
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")).toEqual([
      {
        p_payer_user_id: ME,
        p_tournament_id: TOURNAMENT_ID,
        p_items: [{ user_id: ME, fee_tier: "standard", amount_cents: 5000 }],
      },
    ]);
    expect(json.data).toEqual({
      checkout_url: "https://pay.example/checkout",
      items: [{ registration_id: `reg-${ME}`, participant_id: ME }],
    });
  });

  it("accepts the items form of the request too", async () => {
    await checkout({ items: [{ fee_tier: "early_bird" }] });

    expect(rpcCalls("start_checkout")[0].p_items).toEqual([
      { user_id: ME, fee_tier: "early_bird", amount_cents: 3000 },
    ]);
  });

  it("names the player and the tier on the CHIP line, priced at the line's gross", async () => {
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.purchase.products).toEqual([
      { name: "Test Open · Player: Pat Player · Standard entry", price: gross(5000), quantity: "1" },
    ]);
    expect(purchase.client).toEqual({ email: "p@example.com", full_name: "Pat Player" });
    expect(purchase.reference).toBe(ATTEMPT_ID);
  });

  it("names the paying account on the CHIP receipt when a guardian pays for a dependent (#849)", async () => {
    await checkout({ fee_tier: "junior", participant_id: KAI });

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.client).toEqual({ email: "p@example.com", full_name: "Pat Player" });
    expect(purchase.purchase.products[0].name).toBe("Test Open · Player: Kai Kid · Junior entry");
  });

  it("puts the tournament's dates and venue in the CHIP receipt notes (#849)", async () => {
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.purchase.notes).toBe(
      "1 Jun – 2 Jun 2027 (MYT) · Dewan Orang Ramai, Jalan Sultan Idris, 30000 Ipoh, Perak",
    );
    expect(purchase.purchase.timezone).toBe("Asia/Kuala_Lumpur");
  });

  it("dates the CHIP receipt in the venue's timezone (#849)", async () => {
    tournament = makeTournament({ timezone: "Asia/Jakarta", start_date: "2027-06-01", end_date: "2027-06-01" });
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.purchase.timezone).toBe("Asia/Jakarta");
    expect(purchase.purchase.notes).toMatch(/^1 Jun 2027 \(WIB\) · /);
  });

  it("leaves the payer's name for CHIP to ask when the account has none (#849)", async () => {
    people[0] = { ...people[0], first_name: null, last_name: null };
    await checkout();

    expect(mockCreateChipPurchase.mock.calls[0][0].client).toEqual({ email: "p@example.com" });
  });

  it("builds the CHIP redirects from the slug and the checkout attempt", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.test");
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.success_redirect).toBe(
      `https://example.test/en/tournaments/${SLUG}/register/success?checkout=${ATTEMPT_ID}`,
    );
    expect(purchase.failure_redirect).toBe(
      `https://example.test/en/tournaments/${SLUG}/register/failure?checkout=${ATTEMPT_ID}`,
    );
    expect(purchase.cancel_redirect).toBe(`https://example.test/en/tournaments/${SLUG}/register`);
    vi.unstubAllEnvs();
  });

  it("brings the payer back from CHIP in the language they paid in (#892)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.test");
    await checkout(undefined, { cookie: "NEXT_LOCALE=ms" });

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.success_redirect).toBe(
      `https://example.test/ms/tournaments/${SLUG}/register/success?checkout=${ATTEMPT_ID}`,
    );
    expect(purchase.failure_redirect).toBe(
      `https://example.test/ms/tournaments/${SLUG}/register/failure?checkout=${ATTEMPT_ID}`,
    );
    expect(purchase.cancel_redirect).toBe(`https://example.test/ms/tournaments/${SLUG}/register`);
    vi.unstubAllEnvs();
  });

  it("makes the link unpayable once the hold lapses", async () => {
    const before = Math.floor(Date.now() / 1000);
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.purchase.due_strict).toBe(true);
    expect(purchase.due).toBeGreaterThanOrEqual(before + 600);
    expect(purchase.due).toBeLessThanOrEqual(before + 601);
  });

  it("records the CHIP purchase and link on the checkout attempt", async () => {
    await checkout();

    const update = db.log.find((l) => l.table === "checkout_attempts" && l.calls.some((c) => c[0] === "update"));
    expect(update?.calls).toEqual([
      ["update", { chip_purchase_id: "chip-purchase-1", checkout_url: "https://pay.example/checkout" }],
      ["eq", "id", ATTEMPT_ID],
    ]);
  });

  it("confirms a free tier without CHIP and emails only what the settle confirmed", async () => {
    rpcDefaults({
      settle_checkout_attempt: () => ({ data: { newly_confirmed: [`reg-${ME}`] }, error: null }),
    });

    const res = await checkout({ fee_tier: "titled" });
    const json = await res.json();
    await runAfterCallbacks();

    expect(res.status).toBe(201);
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
    expect(rpcCalls("settle_checkout_attempt")).toEqual([
      { p_checkout_attempt_id: ATTEMPT_ID, p_paid: true, p_amount_cents: 0, p_payment_method: "free" },
    ]);
    expect(json.data.redirect_url).toBe(`/en/tournaments/${SLUG}/register/success?checkout=${ATTEMPT_ID}`);
    expect(mockNotifyConfirmed).toHaveBeenCalledWith(`reg-${ME}`);
  });

  it("doesn't email for a paid tier at checkout", async () => {
    await checkout();
    await runAfterCallbacks();

    expect(mockNotifyConfirmed).not.toHaveBeenCalled();
  });

  it("returns 503 when CHIP won't create the purchase", async () => {
    mockCreateChipPurchase.mockRejectedValue(new Error("gateway down"));

    const res = await checkout();

    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("PAYMENT_GATEWAY_ERROR");
  });

  it.each([
    [{ fee_tier: "nope" }, "Invalid fee tier: nope"],
    [{ fee_tier: "expired" }, "This fee tier has expired"],
  ])("refuses fee tier %j with 400 INVALID_FEE_TIER", async (body, message) => {
    const res = await checkout(body);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({ code: "INVALID_FEE_TIER", message });
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it.each([
    [{}, "fee_tier is required"],
    [{ fee_tier: "standard", participant_id: "not-a-uuid" }, "participant_id must be a player id"],
    [{ items: [] }, "items must list at least one player"],
    [{ items: Array.from({ length: 11 }, () => ({ fee_tier: "standard" })) }, "A checkout can cover at most 10 players"],
    [{ items: [{ fee_tier: "junior", participant_id: KAI }, { fee_tier: "junior", participant_id: KAI }] }, "Each player can only be listed once"],
  ])("refuses %j with a 400", async (body, message) => {
    const res = await checkout(body);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({ code: "VALIDATION_ERROR", message });
  });

  it("refuses once the organizer closed registration early", async () => {
    tournament = makeTournament({ registration_closed_at: OLD });

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe("Registration has been closed by the organizer");
  });

  it("refuses after the deadline", async () => {
    tournament = makeTournament({ registration_deadline: OLD, registration_closed_at: OLD });

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("REGISTRATION_CLOSED");
  });

  it("404s an unpublished or unknown tournament", async () => {
    db.handlers.tournaments = () => ({ data: null, error: { code: "PGRST116" } });

    const res = await checkout();

    expect(res.status).toBe(404);
  });
});

describe("checkout — existing registrations", () => {
  it("says you're already registered", async () => {
    existing = [{ id: "reg-1", user_id: ME, status: "confirmed", fee_tier: "standard", registered_at: OLD, current_payment_id: "p" }];

    const res = await checkout();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({
      code: "ALREADY_REGISTERED",
      message: "You are already registered for this tournament",
    });
  });

  it("refuses a forfeited registration", async () => {
    existing = [{ id: "reg-1", user_id: ME, status: "forfeited", fee_tier: "standard", registered_at: OLD, current_payment_id: "p" }];

    const res = await checkout();

    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/status 'forfeited'/);
  });

  it.each(["failed_payment", "cancelled_payment"])("starts a fresh attempt for a %s registration", async (status) => {
    existing = [{ id: "reg-1", user_id: ME, status, fee_tier: "standard", registered_at: OLD, current_payment_id: "p" }];

    const res = await checkout({ fee_tier: "early_bird" });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")[0].p_items).toEqual([{ user_id: ME, fee_tier: "early_bird", amount_cents: 3000 }]);
  });

  it("hands back the live link for the same cart without starting anything", async () => {
    liveAttempt({ participants: [ME] });

    const res = await checkout();
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.data).toEqual({
      checkout_url: "https://pay.example/live",
      items: [{ registration_id: `reg-${ME}`, participant_id: ME }],
    });
    expect(rpcCalls("start_checkout")).toHaveLength(0);
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
  });

  it("locks the tier while the live link is open", async () => {
    liveAttempt({ participants: [ME] });

    const res = await checkout({ fee_tier: "early_bird" });
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error.code).toBe("PAYMENT_IN_PROGRESS");
    expect(json.error.message).toMatch(/payment in progress for the 'standard' fee/);
    expect(json.error.unlock_at).toBeTruthy();
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("starts fresh when the live attempt never got a link", async () => {
    liveAttempt({ participants: [ME], url: null });

    const res = await checkout({ fee_tier: "early_bird" });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")).toHaveLength(1);
  });

  it("starts fresh once the hold has lapsed", async () => {
    liveAttempt({ participants: [ME], registeredAt: OLD });

    const res = await checkout({ fee_tier: "early_bird" });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")).toHaveLength(1);
  });

  it.each([["with a link", "https://pay.example/theirs"], ["without a link", null]])(
    "leaves another payer's live attempt alone, %s",
    async (_label, url) => {
      liveAttempt({ participants: [KAI], payer: "someone-else", url });

      const res = await checkout({ fee_tier: "junior", participant_id: KAI });
      const json = await res.json();

      expect(res.status).toBe(409);
      expect(json.error.message).toMatch(/^Someone else has a payment in progress for Kai/);
      expect(rpcCalls("start_checkout")).toHaveLength(0);
    },
  );

  it("cancels the purchases of the attempts it superseded, and carries on if CHIP refuses", async () => {
    rpcDefaults({
      start_checkout: (args) =>
        started(args.p_items as never, { superseded_purchase_ids: ["old-1", "old-2"] }),
    });
    mockCancelChipPurchase.mockRejectedValueOnce(new Error("already expired"));

    const res = await checkout();

    expect(res.status).toBe(201);
    expect(mockCancelChipPurchase.mock.calls).toEqual([["old-1"], ["old-2"]]);
    expect(mockCreateChipPurchase).toHaveBeenCalled();
  });
});

describe("checkout — database refusals", () => {
  it.each([
    ["Tournament is full (100 / 100 participants)", "P0001", 422, "CAPACITY_FULL"],
    ["PRIZE_POOL_NOT_FUNDED: registration opens once the prize pool is funded", "P0001", 422, "PRIZE_POOL_NOT_FUNDED"],
    ["UNDER_18: a self-managed account holder under 18 can't register", "P0001", 422, "UNDER_18"],
    ["NOT_GUARDIAN: the payer can't register this participant", "42501", 403, "FORBIDDEN"],
    ["AGED_OUT: the participant has turned 18", "42501", 403, "AGED_OUT"],
    ["ALREADY_REGISTERED: participant x is already registered", "P0001", 409, "ALREADY_REGISTERED"],
    ["INVALID_CART: participant x is in the cart twice", "P0001", 400, "VALIDATION_ERROR"],
    ["something else broke", "XX000", 500, "INTERNAL_ERROR"],
  ])("maps %s to %i %s", async (message, code, status, errorCode) => {
    rpcDefaults({ start_checkout: () => ({ data: null, error: { message, code } }) });

    const res = await checkout();

    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe(errorCode);
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
  });

  it("recovers from losing a create race by re-reading and reusing the winner's live link", async () => {
    let round = 0;
    rpcDefaults({
      start_checkout: () => {
        round++;
        liveAttempt({ participants: [ME] });
        return { data: null, error: { code: "23505", message: "duplicate key" } };
      },
    });

    const res = await checkout();

    expect(round).toBe(1);
    expect(res.status).toBe(201);
    expect((await res.json()).data.checkout_url).toBe("https://pay.example/live");
  });

  it("gives up with a 409 if the race repeats", async () => {
    rpcDefaults({ start_checkout: () => ({ data: null, error: { code: "23505", message: "duplicate key" } }) });

    const res = await checkout();

    expect(res.status).toBe(409);
    expect(rpcCalls("start_checkout")).toHaveLength(2);
  });
});

describe("checkout — several players at once (#506)", () => {
  const cart = {
    items: [
      { fee_tier: "standard" },
      { fee_tier: "junior", participant_id: KAI },
      { fee_tier: "junior", participant_id: LIA },
    ],
  };

  it("checks the caller acts for each dependent and starts one checkout for all three", async () => {
    const res = await checkout(cart);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(mockSessionRpc.mock.calls.map(([, args]) => args.p_user_id)).toEqual([KAI, LIA]);
    expect(rpcCalls("start_checkout")[0]).toEqual({
      p_payer_user_id: ME,
      p_tournament_id: TOURNAMENT_ID,
      p_items: [
        { user_id: ME, fee_tier: "standard", amount_cents: 5000 },
        { user_id: KAI, fee_tier: "junior", amount_cents: 2000 },
        { user_id: LIA, fee_tier: "junior", amount_cents: 2000 },
      ],
    });
    expect(json.data.items.map((i: { participant_id: string }) => i.participant_id)).toEqual([ME, KAI, LIA]);
  });

  it("puts one product line per player on the single CHIP purchase", async () => {
    await checkout(cart);

    expect(mockCreateChipPurchase).toHaveBeenCalledTimes(1);
    expect(mockCreateChipPurchase.mock.calls[0][0].purchase.products).toEqual([
      { name: "Test Open · Player: Pat Player · Standard entry", price: gross(5000), quantity: "1" },
      { name: "Test Open · Player: Kai Kid · Junior entry", price: gross(2000), quantity: "1" },
      { name: "Test Open · Player: Lia Kid · Junior entry", price: gross(2000), quantity: "1" },
    ]);
  });

  it("refuses the whole cart, pointing at each player who can't enter", async () => {
    const res = await checkout({
      items: [
        { fee_tier: "junior" },
        { fee_tier: "junior", participant_id: KAI },
        { fee_tier: "nope", participant_id: LIA },
      ],
    });
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.code).toBe("CART_INVALID");
    expect(json.error.items).toEqual([
      { participant_id: ME, code: "INVALID_FEE_TIER", message: expect.any(String) },
      { participant_id: LIA, code: "INVALID_FEE_TIER", message: "Invalid fee tier: nope" },
    ]);
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("names the dependent who is already registered", async () => {
    existing = [{ id: "reg-kai", user_id: KAI, status: "confirmed", fee_tier: "junior", registered_at: OLD, current_payment_id: "p" }];

    const res = await checkout(cart);
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.items).toEqual([
      { participant_id: KAI, code: "ALREADY_REGISTERED", message: "Kai is already registered for this tournament" },
    ]);
  });

  it("continues a live attempt that covers exactly this cart", async () => {
    liveAttempt({ participants: [ME, KAI, LIA], tiers: ["standard", "junior", "junior"] });

    const res = await checkout(cart);

    expect(res.status).toBe(201);
    expect((await res.json()).data.checkout_url).toBe("https://pay.example/live");
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("won't change who's in a live checkout until it lapses", async () => {
    liveAttempt({ participants: [ME, KAI], tiers: ["standard", "junior"] });

    const res = await checkout(cart);
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error.message).toMatch(/change who's playing or their fees/);
  });

  it("refuses a player the caller doesn't act for, before any write", async () => {
    actsFor = new Set([KAI]);

    const res = await checkout(cart);

    expect(res.status).toBe(403);
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("500s when can_act_for can't be checked", async () => {
    mockSessionRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    const res = await checkout(cart);

    expect(res.status).toBe(500);
  });
});

describe("checkout — eligibility", () => {
  it("refuses a self-managed participant under 18 before any write", async () => {
    people[0].profile = { user_id: ME, date_of_birth: "2015-01-01" };

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("UNDER_18");
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("lets a managed dependent under 18 through", async () => {
    const res = await checkout({ fee_tier: "junior", participant_id: KAI });

    expect(res.status).toBe(201);
  });

  it("checks a dependent's restrictions against their own profile and names them", async () => {
    tournament = makeTournament({ restrictions: [{ type: "gender", value: "female" }] });

    const res = await checkout({ fee_tier: "junior", participant_id: KAI });

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("ELIGIBILITY_ERROR");
  });

  it("500s when the participants can't be read", async () => {
    db.handlers.users = () => ({ data: null, error: { message: "boom" } });

    const res = await checkout();

    expect(res.status).toBe(500);
  });
});

describe("checkout — prize pool gate (#523)", () => {
  beforeEach(() => {
    tournament = makeTournament({ prizes: { distribution: "platform" } });
  });

  it("refuses while a platform prize pool is unfunded", async () => {
    rpcDefaults({ prize_pool_blocks_registration: () => ({ data: true, error: null }) });

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("PRIZE_POOL_NOT_FUNDED");
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("registers once the pool is funded", async () => {
    const res = await checkout();

    expect(res.status).toBe(201);
  });

  it("never checks the pool when the organizer pays the winners", async () => {
    tournament = makeTournament({ prizes: { distribution: "organizer" } });

    await checkout();

    expect(rpcCalls("prize_pool_blocks_registration")).toHaveLength(0);
  });

  it("500s when the pool can't be checked", async () => {
    rpcDefaults({ prize_pool_blocks_registration: () => ({ data: null, error: { message: "boom" } }) });

    const res = await checkout();

    expect(res.status).toBe(500);
  });
});

describe("checkout — identity, audit and rate limit", () => {
  it("429s over the limit, before any registration or CHIP call", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(420);

    const res = await checkout();

    expect(hitWindow).toHaveBeenCalledWith(`development:ratelimit:checkout:user:${ME}`, 10, 600);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("420");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
  });

  it("registers and pays as the resolved users.id, not the auth id", async () => {
    await checkout();

    expect(rpcCalls("start_checkout")[0].p_payer_user_id).toBe(ME);
    const profiles = db.log.find((l) => l.table === "player_profiles");
    expect(has(profiles!.calls, "in", "user_id", [ME])).toBe(true);
  });

  it("audits the checkout as the resolved users.id (#470)", async () => {
    const sent: Headers[] = [];
    rpcDefaults({
      start_checkout: (args) => {
        sent.push(new Headers(withAuditHeaders({})?.headers));
        return started(args.p_items as never);
      },
    });

    await checkout();

    expect(sent).toHaveLength(1);
    expect(sent[0].get("x-audit-context")).toBe("registration.checkout");
    expect(sent[0].get("x-audit-actor")).toBe(ME);
  });

  it("401s without touching the ledger when the session has no users row", async () => {
    mockLookupAppUserId.mockResolvedValueOnce(null);

    const res = await checkout();

    expect(res.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    const res = await checkout();

    expect(res.status).toBe(401);
  });
});

describe("chipReceiptNotes (#849)", () => {
  const base = {
    name: "Test Open",
    start_date: "2027-06-01",
    end_date: "2027-06-02",
    timezone: "Asia/Kuala_Lumpur",
    venue_name: "Dewan Orang Ramai",
    venue_address: "Jalan Sultan Idris, 30000 Ipoh",
    venue_state: "Perak",
  };

  it("doesn't repeat the state when the address already names it", () => {
    expect(chipReceiptNotes({ ...base, venue_address: "Jalan Sultan Idris, 30000 Ipoh, Perak" })).toBe(
      "1 Jun – 2 Jun 2027 (MYT) · Dewan Orang Ramai, Jalan Sultan Idris, 30000 Ipoh, Perak",
    );
  });

  it("joins a multi-line address onto one line", () => {
    expect(chipReceiptNotes({ ...base, venue_address: "Jalan Sultan Idris,\r\n30000 Ipoh\n" })).toBe(
      "1 Jun – 2 Jun 2027 (MYT) · Dewan Orang Ramai, Jalan Sultan Idris, 30000 Ipoh, Perak",
    );
  });

  it("falls back to Malaysia time for an unknown timezone", () => {
    expect(chipReceiptNotes({ ...base, timezone: null })).toMatch(/^1 Jun – 2 Jun 2027 \(MYT\) · /);
  });

  it("stays within CHIP's 10,000-character notes limit", () => {
    expect(chipReceiptNotes({ ...base, venue_address: "x".repeat(20_000) })).toHaveLength(10_000);
  });
});
