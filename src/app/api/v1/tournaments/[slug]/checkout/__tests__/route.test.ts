import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { feeRow } from "@/test/entry-fees";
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
  mockPurge,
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
    mockPurge: vi.fn(),
  };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    from: mockFrom,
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
  notifyRegistrationsConfirmed: mockNotifyConfirmed,
}));

vi.mock("@/services/tournaments/purge-pages", () => ({
  purgeTournamentPages: mockPurge,
}));

vi.mock("@/services/chip/chip", () => ({
  createChipPurchase: mockCreateChipPurchase,
  cancelChipPurchase: mockCancelChipPurchase,
}));

import { POST } from "../route";
import { chipProductName, chipReceiptNotes } from "../_lib/purchase";
import { lookupAppUserId } from "@/services/supabase/identity";
import { appIdFor, playerIdFor } from "@/test/identity";
import { hitWindow } from "@/services/rate-limit/window";
import { withAuditHeaders } from "@/services/supabase/audit-context";

const mockLookupAppUserId = vi.mocked(lookupAppUserId);

const AUTH_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ACCOUNT = appIdFor(AUTH_ID);
const ME = playerIdFor(ACCOUNT);
const KAI = "bbbbbbbb-0000-4000-8000-00000000000a";
const LIA = "bbbbbbbb-0000-4000-8000-00000000000b";
const SLUG = "test-open";
const TOURNAMENT_ID = "00000000-0000-0000-0000-000000000001";
const ATTEMPT_ID = "cccccccc-0000-0000-0000-000000000001";
const OLD = new Date(Date.now() - 60 * 60_000).toISOString();
const LIVE_DUE = new Date(Date.now() + 9 * 60_000).toISOString();
const NEW_DUE = new Date(Date.now() + 10 * 60_000).toISOString();

interface Person {
  id: string;
  has_account: boolean;
  first_name: string | null;
  last_name: string | null;
  profile?: Record<string, unknown> | null;
}

const COMPLETE = { nationality: "MY", id_last4: "0001" };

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
    entry_fees: [feeRow(), feeRow({ id: 2, tier: "age_based", amount_cents: 2000, max_age: 19 })],
    age_cutoff: "january_1",
    prizes: null,
    max_participants: 100,
    registration_deadline: "2099-12-31T23:59:59Z",
    registration_closed_at: null,
    registration_paused: false,
    start_date: "2027-06-01",
    end_date: "2027-06-02",
    timezone: "Asia/Kuala_Lumpur",
    venue_name: "Dewan Orang Ramai",
    venue_city: "Jalan Sultan Idris, 30000 Ipoh",
    venue_state: "Perak",
    max_rating: null,
    min_age: null,
    max_age: null,
    nationality: null,
    gender: null,
    format: { type: "rapid" },
    is_fide_rated: false,
    is_national_rated: false,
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

function priceOf(entryFeeId: number) {
  const fee = (tournament.entry_fees as ReturnType<typeof feeRow>[]).find((f) => f.id === entryFeeId)!;
  const early = fee.early_bird_until !== null && new Date() < new Date(fee.early_bird_until);
  return fee.amount_cents - (early ? (fee.early_bird_discount_cents ?? 0) : 0);
}

type Item = { player_id: string; entry_fee_id: number };

function started(items: Item[], extra: Record<string, unknown> = {}) {
  const lines = items.map((item) => {
    const price = priceOf(item.entry_fee_id);
    return {
      player_id: item.player_id,
      registration_id: `reg-${item.player_id}`,
      entry_fee_id: item.entry_fee_id,
      gross_amount_cents: price === 0 ? 0 : gross(price),
    };
  });
  return {
    data: {
      checkout_attempt_id: ATTEMPT_ID,
      total_gross_cents: lines.reduce((s, l) => s + l.gross_amount_cents, 0),
      due_at: NEW_DUE,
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
        started(args.p_items as Item[]),
      );
    }
    if (name === "settle_checkout_attempt") {
      return Promise.resolve({ data: { newly_confirmed: [] }, error: null });
    }
    if (name === "prize_pool_blocks_registration") return Promise.resolve({ data: false, error: null });
    return Promise.resolve({ data: null, error: null });
  });
}

const SHOWN = 9000;

function request(body: unknown = { entry_fee_id: 1 }, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/v1/tournaments/${SLUG}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(
      body !== null && typeof body === "object" ? { total_cents: SHOWN, ...body } : body,
    ),
  });
}

function checkout(body?: unknown, headers?: Record<string, string>) {
  return POST(request(body, headers), { params: Promise.resolve({ slug: SLUG }) });
}

function liveAttempt({
  participants,
  payer = ACCOUNT,
  url = "https://pay.example/live",
  tiers,
  dueAt = LIVE_DUE,
}: {
  participants: string[];
  payer?: string;
  url?: string | null;
  tiers?: string[];
  dueAt?: string;
}) {
  existing = participants.map((id) => ({
    id: `reg-${id}`,
    player_id: id,
    status: "pending_payment",
    tier: "standard",
    current_payment_id: `live-pay-${id}`,
  }));
  currentPayments = participants.map((id) => ({ id: `live-pay-${id}`, checkout_attempt_id: "live-attempt" }));
  attempts = [{ id: "live-attempt", payer_user_id: payer, checkout_url: url, status: "pending", due_at: dueAt }];
  attemptLines = participants.map((id, i) => ({
    checkout_attempt_id: "live-attempt",
    registration_id: `reg-${id}`,
    registration: {
      player_id: id,
      entry_fee_id: tiers?.[i] === "age_based" ? 2 : 1,
      fee: { tier: tiers?.[i] ?? "standard" },
    },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  db.log.length = 0;
  tournament = makeTournament();
  people = [
    { id: ME, has_account: true, first_name: "Pat", last_name: "Player", profile: { date_of_birth: "1990-01-01", gender: "male", ...COMPLETE } },
    { id: KAI, has_account: false, first_name: "Kai", last_name: "Kid", profile: { date_of_birth: "2016-01-01", gender: "male", ...COMPLETE } },
    { id: LIA, has_account: false, first_name: "Lia", last_name: "Kid", profile: { date_of_birth: "2017-01-01", gender: "female", ...COMPLETE } },
  ];
  existing = [];
  currentPayments = [];
  attempts = [];
  attemptLines = [];
  actsFor = new Set([KAI, LIA]);

  db.handlers = {
    tournaments: () => ({ data: tournament, error: null }),
    players: (calls) => {
      const ids = (calls.find((c) => c[0] === "in")?.[2] as string[]) ?? [];
      return {
        data: people
          .filter((p) => ids.includes(p.id))
          .map(({ id, has_account, first_name, last_name, profile }) => ({
            id,
            user_id: has_account ? ACCOUNT : null,
            first_name,
            last_name,
            ...profile,
          })),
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
  mockSessionRpc.mockImplementation((_name: string, args: { p_player_id: string }) =>
    Promise.resolve({ data: actsFor.has(args.p_player_id), error: null }),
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
        p_payer_user_id: ACCOUNT,
        p_tournament_id: TOURNAMENT_ID,
        p_items: [{ player_id: ME, entry_fee_id: 1 }],
        p_shown_total_cents: SHOWN,
      },
    ]);
    expect(json.data).toEqual({
      checkout_url: "https://pay.example/checkout",
      items: [{ registration_id: `reg-${ME}`, participant_id: ME }],
    });
  });

  it("accepts the items form of the request too", async () => {
    await checkout({ items: [{ entry_fee_id: 1 }] });

    expect(rpcCalls("start_checkout")[0].p_items).toEqual([
      { player_id: ME, entry_fee_id: 1 },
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
    await checkout({ entry_fee_id: 2, participant_id: KAI });

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.client).toEqual({ email: "p@example.com", full_name: "Pat Player" });
    expect(purchase.purchase.products[0].name).toBe("Test Open · Player: Kai Kid · Age Based entry");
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
    await checkout();

    const purchase = mockCreateChipPurchase.mock.calls[0][0];
    expect(purchase.purchase.due_strict).toBe(true);
    expect(purchase.due).toBe(Math.floor(new Date(NEW_DUE).getTime() / 1000));
  });

  it("records the CHIP purchase and link on the checkout attempt", async () => {
    await checkout();

    const update = db.log.find((l) => l.table === "checkout_attempts" && l.calls.some((c) => c[0] === "update"));
    expect(update?.calls).toEqual([
      ["update", { gateway_transaction_id: "chip-purchase-1", checkout_url: "https://pay.example/checkout" }],
      ["eq", "id", ATTEMPT_ID],
    ]);
  });

  it("confirms a free tier without CHIP and emails only what the settle confirmed", async () => {
    rpcDefaults({
      settle_checkout_attempt: () => ({ data: { newly_confirmed: [`reg-${ME}`] }, error: null }),
    });

    tournament = makeTournament({ entry_fees: [feeRow({ amount_cents: 0 })] });
    const res = await checkout({ entry_fee_id: 1 });
    const json = await res.json();
    await runAfterCallbacks();

    expect(res.status).toBe(201);
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
    expect(rpcCalls("settle_checkout_attempt")).toEqual([
      {
        p_checkout_attempt_id: ATTEMPT_ID,
        p_paid: true,
        p_amount_cents: 0,
        p_payment_method: "free",
        p_gateway_fee_cents: null,
      },
    ]);
    expect(json.data.redirect_url).toBe(`/en/tournaments/${SLUG}/register/success?checkout=${ATTEMPT_ID}`);
    expect(mockNotifyConfirmed.mock.calls).toEqual([[[`reg-${ME}`]]]);
  });

  it("refreshes the tournament's cached pages once a free entry is confirmed (#1216)", async () => {
    tournament = makeTournament({ entry_fees: [feeRow({ amount_cents: 0 })] });

    await checkout({ entry_fee_id: 1 });

    expect(mockPurge.mock.calls).toEqual([[TOURNAMENT_ID]]);
  });

  it("leaves the cached pages alone when a free entry fails to settle", async () => {
    rpcDefaults({
      settle_checkout_attempt: () => ({ data: null, error: { code: "XX000", message: "down" } }),
    });
    tournament = makeTournament({ entry_fees: [feeRow({ amount_cents: 0 })] });

    const res = await checkout({ entry_fee_id: 1 });

    expect(res.status).toBe(500);
    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("leaves the cached pages to the webhook for a paid entry", async () => {
    await checkout();

    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("doesn't email for a paid tier at checkout", async () => {
    await checkout();
    await runAfterCallbacks();

    expect(mockNotifyConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ["en", "The price is now RM100.00. Confirm again to pay this amount."],
    ["ms", "Harga kini RM100.00. Sahkan semula untuk membayar jumlah ini."],
  ])("asks to confirm again, without a payment, when the price went up while the page was open (%s)", async (locale, message) => {
    rpcDefaults({
      start_checkout: () => ({
        data: null,
        error: {
          code: "P0001",
          message: "PRICE_CHANGED: the total is now 10000 sen, the payer was shown 8000",
          details: "10000",
        },
      }),
    });

    const res = await checkout({ entry_fee_id: 1, total_cents: 8000 }, { cookie: `NEXT_LOCALE=${locale}` });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({
      code: "PRICE_CHANGED",
      message,
      total_cents: 10000,
      now: expect.any(String),
    });
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
  });

  it("returns 503 when CHIP won't create the purchase", async () => {
    mockCreateChipPurchase.mockRejectedValue(new Error("gateway down"));

    const res = await checkout();

    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("PAYMENT_GATEWAY_ERROR");
  });

  it("refuses a fee that isn't the tournament's with 400 INVALID_FEE_TIER", async () => {
    const res = await checkout({ entry_fee_id: 99 });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toEqual({ code: "INVALID_FEE_TIER", message: "Invalid entry fee: 99" });
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it.each([
    ["2099-01-01T00:00:00Z", "Early Bird entry", 3000],
    ["2020-01-01T00:00:00Z", "Standard entry", 5000],
  ])("names the standard fee by its early-bird period (until %s)", async (until, label, price) => {
    tournament = makeTournament({
      entry_fees: [feeRow({ early_bird_until: until, early_bird_discount_cents: 2000 })],
    });
    await checkout();

    expect(rpcCalls("start_checkout")[0].p_items).toEqual([{ player_id: ME, entry_fee_id: 1 }]);
    expect(mockCreateChipPurchase.mock.calls[0][0].purchase.products[0]).toEqual({
      name: `Test Open · Player: Pat Player · ${label}`,
      price: gross(price),
      quantity: "1",
    });
  });

  it("doesn't tell CHIP that a player pays the OKU fee", () => {
    const line = { participantName: "Pat Player", feeTier: "oku" };
    expect(chipProductName("Test Open", line)).toBe("Test Open · Player: Pat Player · Entry");
  });

  it.each([
    [{}, "entry_fee_id is required"],
    [{ entry_fee_id: "1" }, "entry_fee_id is required"],
    [{ entry_fee_id: 1.5 }, "entry_fee_id is required"],
    [{ entry_fee_id: 1, total_cents: undefined }, "total_cents is required"],
    [{ entry_fee_id: 1, total_cents: "9000" }, "total_cents is required"],
    [{ entry_fee_id: 1, total_cents: -1 }, "total_cents is required"],
    [{ entry_fee_id: 1, participant_id: "not-a-uuid" }, "participant_id must be a player id"],
    [{ items: [] }, "items must list at least one player"],
    [{ items: Array.from({ length: 11 }, () => ({ entry_fee_id: 1 })) }, "A checkout can cover at most 10 players"],
    [{ items: [{ entry_fee_id: 2, participant_id: KAI }, { entry_fee_id: 2, participant_id: KAI }] }, "Each player can only be listed once"],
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

  it("refuses a new entry while registration is paused", async () => {
    tournament = makeTournament({ registration_paused: true });

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error).toEqual({
      code: "REGISTRATION_PAUSED",
      message: "Registration is paused",
    });
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("still points to a payment started before registration was paused", async () => {
    tournament = makeTournament({ registration_paused: true });
    liveAttempt({
      participants: [KAI],
      payer: "someone-else",
      url: "https://pay.example/theirs",
    });

    const res = await checkout({ entry_fee_id: 2, participant_id: KAI });

    expect(res.status).toBe(409);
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
    existing = [{ id: "reg-1", player_id: ME, status: "confirmed", tier: "standard", current_payment_id: "p" }];

    const res = await checkout();

    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({
      code: "ALREADY_REGISTERED",
      message: "You are already registered for this tournament",
    });
  });

  it("refuses a withdrawn registration", async () => {
    existing = [{ id: "reg-1", player_id: ME, status: "withdrawn", tier: "standard", current_payment_id: "p" }];

    const res = await checkout();

    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/status 'withdrawn'/);
  });

  it.each(["payment_failed", "payment_expired"])("starts a fresh attempt for a registration cancelled for %s", async (reason) => {
    existing = [{ id: "reg-1", player_id: ME, status: "cancelled", cancellation_reason: reason, tier: "standard", current_payment_id: "p" }];

    const res = await checkout({ entry_fee_id: 1 });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")[0].p_items).toEqual([{ player_id: ME, entry_fee_id: 1 }]);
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

  it("locks the fee while the live link is open", async () => {
    liveAttempt({ participants: [ME], tiers: ["age_based"] });

    const res = await checkout({ entry_fee_id: 1 });
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error.code).toBe("PAYMENT_IN_PROGRESS");
    expect(json.error.message).toMatch(/payment in progress for the 'age_based' fee/);
    expect(json.error.unlock_at).toBeTruthy();
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("starts fresh when the live attempt never got a link", async () => {
    liveAttempt({ participants: [ME], url: null });

    const res = await checkout({ entry_fee_id: 1 });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")).toHaveLength(1);
  });

  it("starts fresh once the hold has lapsed", async () => {
    liveAttempt({ participants: [ME], dueAt: OLD });

    const res = await checkout({ entry_fee_id: 1 });

    expect(res.status).toBe(201);
    expect(rpcCalls("start_checkout")).toHaveLength(1);
  });

  it.each([["with a link", "https://pay.example/theirs"], ["without a link", null]])(
    "leaves another payer's live attempt alone, %s",
    async (_label, url) => {
      liveAttempt({ participants: [KAI], payer: "someone-else", url });

      const res = await checkout({ entry_fee_id: 2, participant_id: KAI });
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
    ["REGISTRATION_PAUSED: registration for tournament x is paused", "P0001", 422, "REGISTRATION_PAUSED"],
    ["TOURNAMENT_NOT_OPEN: registration for tournament x is not open", "P0001", 422, "REGISTRATION_CLOSED"],
    ["UNDER_18: a self-managed account holder under 18 can't register", "P0001", 422, "UNDER_18"],
    ["NOT_GUARDIAN: the payer can't register this participant", "42501", 403, "FORBIDDEN"],
    ["AGED_OUT: the participant has turned 18", "42501", 403, "AGED_OUT"],
    ["ALREADY_REGISTERED: participant x is already registered", "P0001", 409, "ALREADY_REGISTERED"],
    ["FEE_NOT_ELIGIBLE: participant x does not qualify for entry fee 1", "P0001", 422, "FEE_NOT_ELIGIBLE"],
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
      { entry_fee_id: 1 },
      { entry_fee_id: 2, participant_id: KAI },
      { entry_fee_id: 2, participant_id: LIA },
    ],
  };

  it("checks the caller acts for each dependent and starts one checkout for all three", async () => {
    const res = await checkout(cart);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(mockSessionRpc.mock.calls.map(([, args]) => args.p_player_id)).toEqual([KAI, LIA]);
    expect(rpcCalls("start_checkout")[0]).toEqual({
      p_payer_user_id: ACCOUNT,
      p_tournament_id: TOURNAMENT_ID,
      p_items: [
        { player_id: ME, entry_fee_id: 1 },
        { player_id: KAI, entry_fee_id: 2 },
        { player_id: LIA, entry_fee_id: 2 },
      ],
      p_shown_total_cents: SHOWN,
    });
    expect(json.data.items.map((i: { participant_id: string }) => i.participant_id)).toEqual([ME, KAI, LIA]);
  });

  it("puts one product line per player on the single CHIP purchase", async () => {
    await checkout(cart);

    expect(mockCreateChipPurchase).toHaveBeenCalledTimes(1);
    expect(mockCreateChipPurchase.mock.calls[0][0].purchase.products).toEqual([
      { name: "Test Open · Player: Pat Player · Standard entry", price: gross(5000), quantity: "1" },
      { name: "Test Open · Player: Kai Kid · Age Based entry", price: gross(2000), quantity: "1" },
      { name: "Test Open · Player: Lia Kid · Age Based entry", price: gross(2000), quantity: "1" },
    ]);
  });

  describe("when the cart doesn't fit (#1216)", () => {
    const full = (taken: number) => ({
      start_checkout: () => ({
        data: null,
        error: { code: "P0001", message: "Tournament is full (100 / 100 participants)" },
      }),
      count_taken_seats: () => ({ data: taken, error: null }),
    });

    it.each([
      ["en", 99, "Only 1 spot is left, but you're registering 3 players"],
      ["en", 98, "Only 2 spots are left, but you're registering 3 players"],
      ["ms", 99, "Hanya 1 tempat lagi, tetapi anda mendaftarkan 3 pemain"],
    ])("says how many spots are left (%s, %i taken)", async (locale, taken, message) => {
      rpcDefaults(full(taken));

      const res = await checkout(cart, { cookie: `NEXT_LOCALE=${locale}` });

      expect(res.status).toBe(422);
      expect((await res.json()).error).toEqual({ code: "CAPACITY_FULL", message });
      expect(rpcCalls("count_taken_seats")).toEqual([{ p_tournament_id: TOURNAMENT_ID }]);
      expect(mockCreateChipPurchase).not.toHaveBeenCalled();
    });

    it("says it's full when no spots are left", async () => {
      rpcDefaults(full(100));

      const res = await checkout(cart);

      expect((await res.json()).error.message).toBe("Tournament is full");
    });

    it("says it's full when the seats can't be counted", async () => {
      rpcDefaults({
        ...full(0),
        count_taken_seats: () => ({ data: null, error: { code: "XX000", message: "down" } }),
      });

      const res = await checkout(cart);

      expect((await res.json()).error.message).toBe("Tournament is full");
    });

    it("counts the spots held by the payer's own earlier try as left", async () => {
      liveAttempt({ participants: [ME, KAI], url: null });
      rpcDefaults(full(100));

      const res = await checkout(cart);

      expect((await res.json()).error.message).toBe(
        "Only 2 spots are left, but you're registering 3 players",
      );
    });
  });

  it("refuses the whole cart, pointing at each player who can't enter", async () => {
    const res = await checkout({
      items: [
        { entry_fee_id: 2 },
        { entry_fee_id: 2, participant_id: KAI },
        { entry_fee_id: 99, participant_id: LIA },
      ],
    });
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.code).toBe("CART_INVALID");
    expect(json.error.items).toEqual([
      { participant_id: ME, code: "INVALID_FEE_TIER", message: expect.any(String) },
      { participant_id: LIA, code: "INVALID_FEE_TIER", message: "Invalid entry fee: 99" },
    ]);
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("names the dependent who is already registered", async () => {
    existing = [{ id: "reg-kai", player_id: KAI, status: "confirmed", tier: "age_based", current_payment_id: "p" }];

    const res = await checkout(cart);
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.items).toEqual([
      { participant_id: KAI, code: "ALREADY_REGISTERED", message: "Kai is already registered for this tournament" },
    ]);
  });

  it("continues a live attempt that covers exactly this cart", async () => {
    liveAttempt({ participants: [ME, KAI, LIA], tiers: ["standard", "age_based", "age_based"] });

    const res = await checkout(cart);

    expect(res.status).toBe(201);
    expect((await res.json()).data.checkout_url).toBe("https://pay.example/live");
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("won't change who's in a live checkout until it lapses", async () => {
    liveAttempt({ participants: [ME, KAI], tiers: ["standard", "age_based"] });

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
  it("refuses a participant with an account under 18 before any write", async () => {
    people[0].profile = { date_of_birth: "2015-01-01" };

    const res = await checkout();

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("UNDER_18");
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("lets a dependent with no account under 18 through", async () => {
    const res = await checkout({ entry_fee_id: 2, participant_id: KAI });

    expect(res.status).toBe(201);
  });

  it("checks a dependent's restrictions against their own profile and names them", async () => {
    tournament = makeTournament({ gender: "female" });

    const res = await checkout({ entry_fee_id: 2, participant_id: KAI });

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("ELIGIBILITY_ERROR");
  });

  it("500s when the participants can't be read", async () => {
    db.handlers.players = () => ({ data: null, error: { message: "boom" } });

    const res = await checkout();

    expect(res.status).toBe(500);
  });
});

describe("checkout — complete profiles", () => {
  it.each([
    ["date_of_birth", "date of birth"],
    ["gender", "gender"],
    ["nationality", "nationality"],
    ["id_last4", "identity document"],
  ])("refuses a player without %s, paid or free", async (column, label) => {
    people[0].profile = { ...people[0].profile, [column]: null };
    for (const amount_cents of [5000, 0]) {
      tournament = makeTournament({ entry_fees: [feeRow({ amount_cents })] });

      const res = await checkout();

      expect(res.status).toBe(422);
      expect((await res.json()).error).toMatchObject({
        code: "VALIDATION_ERROR",
        message: `Your profile is missing details needed to register: ${label}`,
      });
    }
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("names the incomplete player in a cart, whatever the payer's profile", async () => {
    people[1].profile = { date_of_birth: "2016-01-01" };

    const res = await checkout({
      items: [
        { entry_fee_id: 1 },
        { entry_fee_id: 1, participant_id: KAI },
      ],
    });

    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.items).toEqual([
      expect.objectContaining({
        participant_id: KAI,
        code: "VALIDATION_ERROR",
        message:
          "Kai's profile is missing details needed to register: gender, nationality, and identity document",
      }),
    ]);
    expect(rpcCalls("start_checkout")).toHaveLength(0);
  });

  it("words the database's own refusal the same way", async () => {
    rpcDefaults({
      start_checkout: () => ({
        data: null,
        error: {
          code: "P0001",
          message: "PROFILE_INCOMPLETE: Kai Kid is missing gender",
          details: JSON.stringify({ player_id: KAI, missing: ["gender"] }),
        },
      }),
    });

    const res = await checkout({ entry_fee_id: 1, participant_id: KAI });

    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Kai's profile is missing details needed to register: gender",
    });
  });
});

describe("checkout — identity, audit and rate limit", () => {
  it("429s over the limit, before any registration or CHIP call", async () => {
    vi.mocked(hitWindow).mockResolvedValueOnce(420);

    const res = await checkout();

    expect(hitWindow).toHaveBeenCalledWith(`development:ratelimit:checkout:user:${ACCOUNT}`, 10, 600);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("420");
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockCreateChipPurchase).not.toHaveBeenCalled();
  });

  it("pays as the account and registers the account's player row", async () => {
    await checkout();

    expect(rpcCalls("start_checkout")[0].p_payer_user_id).toBe(ACCOUNT);
    const profiles = db.log.find((l) => l.table === "players");
    expect(has(profiles!.calls, "in", "id", [ME])).toBe(true);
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
    expect(sent[0].get("x-audit-actor")).toBe(ACCOUNT);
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
    venue_city: "Jalan Sultan Idris, 30000 Ipoh",
    venue_state: "Perak",
  };

  it("doesn't repeat the state when the address already names it", () => {
    expect(chipReceiptNotes({ ...base, venue_city: "Jalan Sultan Idris, 30000 Ipoh, Perak" })).toBe(
      "1 Jun – 2 Jun 2027 (MYT) · Dewan Orang Ramai, Jalan Sultan Idris, 30000 Ipoh, Perak",
    );
  });

  it("joins a multi-line address onto one line", () => {
    expect(chipReceiptNotes({ ...base, venue_city: "Jalan Sultan Idris,\r\n30000 Ipoh\n" })).toBe(
      "1 Jun – 2 Jun 2027 (MYT) · Dewan Orang Ramai, Jalan Sultan Idris, 30000 Ipoh, Perak",
    );
  });

  it("falls back to Malaysia time for an unknown timezone", () => {
    expect(chipReceiptNotes({ ...base, timezone: null })).toMatch(/^1 Jun – 2 Jun 2027 \(MYT\) · /);
  });

  it("stays within CHIP's 10,000-character notes limit", () => {
    expect(chipReceiptNotes({ ...base, venue_city: "x".repeat(20_000) })).toHaveLength(10_000);
  });
});
