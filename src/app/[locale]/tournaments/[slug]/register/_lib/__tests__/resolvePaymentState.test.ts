import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayPurchase } from "@/services/gateway/purchases";
import { runAfterCallbacks } from "@/test/after";

const { mockFrom, mockRpc, mockGetPurchase, tables } = vi.hoisted(() => {
  const tables: Record<string, () => unknown> = {};

  function makeBuilder(table: string) {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit", "single", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (
      onfulfilled: (v: unknown) => unknown,
      onrejected?: (r: unknown) => unknown,
    ) =>
      Promise.resolve(tables[table]?.() ?? { data: null, error: null }).then(
        onfulfilled,
        onrejected,
      );
    return b;
  }

  const mockFrom = vi.fn((table: string) => makeBuilder(table));
  const mockRpc = vi.fn(
    (): Promise<{ data: unknown; error: unknown }> =>
      Promise.resolve({ data: null, error: null }),
  );
  const mockGetPurchase = vi.fn();
  return { mockFrom, mockRpc, mockGetPurchase, tables };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

vi.mock("@/services/gateway/purchases", () => ({
  getPurchase: mockGetPurchase,
}));

function purchase(over: Partial<GatewayPurchase>): GatewayPurchase {
  return {
    outcome: "pending",
    refund: "none",
    totalCents: null,
    refundableCents: null,
    lastRefundId: null,
    paymentMethod: null,
    feeCents: null,
    ...over,
  };
}

const { mockNotifyConfirmed } = vi.hoisted(() => ({ mockNotifyConfirmed: vi.fn() }));
vi.mock("@/services/registrations/notify", () => ({
  notifyRegistrationsConfirmed: mockNotifyConfirmed,
}));

const { mockPurge } = vi.hoisted(() => ({ mockPurge: vi.fn() }));
vi.mock("@/services/tournaments/purge-pages", () => ({
  purgeTournamentPages: mockPurge,
}));

import { resolveCheckoutState, resolvePaymentState } from "../resolvePaymentState";
import { withAuditHeaders } from "@/services/supabase/audit-context";

const TOURNAMENT_ID = "00000000-0000-0000-0000-000000000001";
const USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const PLAYER_ID = "pppppppp-0000-0000-0000-000000000001";
const ATTEMPT_ID = "cccccccc-0000-0000-0000-000000000001";
const OLD = "2026-01-01T00:00:00Z";
const recent = () => new Date().toISOString();
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();

function registration(status: string, registeredAt = OLD, id = "reg-uuid", playerId = PLAYER_ID) {
  const [state, reason] =
    status === "payment_failed" || status === "payment_expired"
      ? ["cancelled", status]
      : [status, null];
  return {
    id,
    player_id: playerId,
    tournament_id: TOURNAMENT_ID,
    tier: "standard",
    status: state,
    created_at: registeredAt,
    confirmed_at: null,
    cancelled_at: null,
    cancellation_reason: reason,
    current_payment_id: `pay-${id}`,
  };
}

function attempt(overrides: Record<string, unknown> = {}) {
  return {
    id: ATTEMPT_ID,
    tournament_id: TOURNAMENT_ID,
    payer_user_id: USER_ID,
    status: "pending",
    total_gross_cents: 5500,
    gateway_transaction_id: "purchase-1",
    checkout_url: "https://gate.test/p/1",
    created_at: OLD,
    due_at: OLD,
    ...overrides,
  };
}

function given({
  reg = null,
  regs = null,
  att = null,
}: {
  reg?: unknown;
  regs?: unknown[] | null;
  att?: unknown;
}) {
  tables.registrations = () => ({ data: regs ?? reg, error: null });
  tables.payments = () => ({
    data: regs
      ? (regs as { id: string }[]).map((r) => ({ id: `pay-${r.id}`, registration_id: r.id }))
      : { checkout_attempt_id: att ? ATTEMPT_ID : null },
    error: null,
  });
  tables.checkout_attempts = () => ({ data: att, error: null });
}

function settledWith(result: Record<string, unknown>) {
  mockRpc.mockImplementation(((fn: string) =>
    Promise.resolve({
      data:
        fn === "settle_checkout_attempt"
          ? {
              checkout_attempt_id: ATTEMPT_ID,
              registration_ids: ["reg-uuid"],
              already_processed: false,
              amount_mismatch: false,
              newly_confirmed: [],
              ...result,
            }
          : [],
      error: null,
    })) as never);
}

function settleCalls() {
  return (mockRpc.mock.calls as unknown as [string, Record<string, unknown>][]).filter(
    ([fn]) => fn === "settle_checkout_attempt",
  );
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key];
  mockRpc.mockImplementation(() => Promise.resolve({ data: [], error: null }));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("resolvePaymentState", () => {
  it("returns 'none' when the player has no registration", async () => {
    given({});
    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    expect(result).toEqual({ state: "none", registration: null });
    expect(mockGetPurchase).not.toHaveBeenCalled();
  });

  it("returns 'confirmed' without reconciling when already confirmed", async () => {
    given({ reg: registration("confirmed") });
    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    expect(result.state).toBe("confirmed");
    expect(mockGetPurchase).not.toHaveBeenCalled();
  });

  it("reconciles the registration's checkout attempt when the gateway reports it paid", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500, paymentMethod: "fpx_b2c", feeCents: 100 }));
    settledWith({});

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(mockGetPurchase).toHaveBeenCalledWith("purchase-1");
    expect(settleCalls()[0][1]).toEqual({
      p_checkout_attempt_id: ATTEMPT_ID,
      p_paid: true,
      p_amount_cents: 5500,
      p_payment_method: "fpx_b2c",
      p_gateway_fee_cents: 100,
    });
    expect(result.state).toBe("confirmed");
    expect(result.registration?.status).toBe("confirmed");
  });

  it("emails every player this reconcile confirmed", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500 }));
    settledWith({ newly_confirmed: ["reg-uuid", "reg-kai"] });

    await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    await runAfterCallbacks();

    expect(mockNotifyConfirmed.mock.calls).toEqual([[["reg-uuid", "reg-kai"]]]);
  });

  it("refreshes the tournament's cached pages after the render when it settles the payment (#1216)", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500 }));
    settledWith({});

    await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    expect(mockPurge).not.toHaveBeenCalled();

    await runAfterCallbacks();
    expect(mockPurge.mock.calls).toEqual([[TOURNAMENT_ID]]);
  });

  it.each([
    ["the webhook settled it first", { already_processed: true }],
    ["the amount doesn't match", { amount_mismatch: true }],
  ])("leaves the cached pages alone when %s", async (_why, result) => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500 }));
    settledWith(result);

    await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    await runAfterCallbacks();

    expect(mockPurge).not.toHaveBeenCalled();
  });

  it("rescues a payment_failed registration when the same purchase later cleared", async () => {
    given({ reg: registration("payment_failed"), att: attempt({ status: "failed" }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500 }));
    settledWith({ newly_confirmed: ["reg-uuid"] });

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("confirmed");
  });

  it("keeps a payment_failed registration 'failed' while the gateway still reports a failure", async () => {
    given({ reg: registration("payment_failed"), att: attempt({ status: "failed" }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "failed" }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("failed");
    expect(settleCalls()).toHaveLength(0);
  });

  it("fails a pending checkout attempt the gateway reports as an error", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "failed", totalCents: 5500 }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(settleCalls()[0][1]).toMatchObject({ p_checkout_attempt_id: ATTEMPT_ID, p_paid: false });
    expect(result.state).toBe("failed");
    expect(result.registration).toMatchObject({
      status: "cancelled",
      cancellation_reason: "payment_failed",
    });
  });

  it("stays 'pending' when settlement reports an amount mismatch", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 1 }));
    settledWith({ amount_mismatch: true });

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("pending");
  });

  it("stays 'pending' when the gateway isn't terminal and the hold is live", async () => {
    given({ reg: registration("pending_payment", recent()), att: attempt({ due_at: soon() }) });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "pending" }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("pending");
    expect(mockRpc).not.toHaveBeenCalledWith("expire_stale_pending_payments", expect.anything());
  });

  it("expires a lapsed hold the gateway still reports as open", async () => {
    given({ reg: registration("pending_payment"), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "pending" }));
    mockRpc.mockImplementation(() => Promise.resolve({ data: [{ registration_id: "reg-uuid" }], error: null }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(mockRpc).toHaveBeenCalledWith(
      "expire_stale_pending_payments",
      expect.objectContaining({ p_registration_id: "reg-uuid" }),
    );
    expect(result.state).toBe("failed");
    expect(result.registration).toMatchObject({
      status: "cancelled",
      cancellation_reason: "payment_expired",
    });
  });

  it("stays 'pending' when the expiry sweep expired nothing", async () => {
    given({ reg: registration("pending_payment"), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "pending" }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("pending");
  });

  it("expires a lapsed hold whose attempt never got a purchase", async () => {
    given({ reg: registration("pending_payment"), att: attempt({ gateway_transaction_id: null }) });
    mockRpc.mockImplementation(() => Promise.resolve({ data: [{ registration_id: "reg-uuid" }], error: null }));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(mockGetPurchase).not.toHaveBeenCalled();
    expect(result.state).toBe("failed");
  });

  it("degrades to 'pending' when the gateway can't be reached", async () => {
    given({ reg: registration("pending_payment"), att: attempt() });
    mockGetPurchase.mockRejectedValue(new Error("network"));

    const result = await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);

    expect(result.state).toBe("pending");
    expect(mockRpc).not.toHaveBeenCalledWith("expire_stale_pending_payments", expect.anything());
  });

  it("runs its reads and writes as the player, labelled registration.payment-return", async () => {
    given({ reg: registration("pending_payment"), att: attempt({ gateway_transaction_id: null }) });
    const seen: Headers[] = [];
    const capture = () => seen.push(new Headers(withAuditHeaders()?.headers));
    const original = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      capture();
      return original(table);
    });

    try {
      await resolvePaymentState(TOURNAMENT_ID, PLAYER_ID, USER_ID);
    } finally {
      mockFrom.mockImplementation(original);
    }

    expect(seen.length).toBeGreaterThan(0);
    for (const headers of seen) {
      expect(headers.get("x-audit-context")).toBe("registration.payment-return");
      expect(headers.get("x-audit-actor")).toBe(USER_ID);
    }
  });
});

describe("resolveCheckoutState", () => {
  const cart = (status: string, registeredAt = recent()) => [
    registration(status, registeredAt, "reg-me"),
    registration(status, registeredAt, "reg-kai", "kai"),
  ];

  it("shows nothing for someone else's checkout", async () => {
    given({ regs: cart("pending_payment"), att: attempt({ payer_user_id: "someone-else" }) });

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);

    expect(result).toEqual({ state: "none", tournamentId: null, registrations: [] });
    expect(mockGetPurchase).not.toHaveBeenCalled();
  });

  it("confirms a paid attempt without asking the gateway and lists every registration", async () => {
    given({ regs: cart("confirmed"), att: attempt({ status: "paid" }) });

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);

    expect(mockGetPurchase).not.toHaveBeenCalled();
    expect(result.state).toBe("confirmed");
    expect(result.tournamentId).toBe(TOURNAMENT_ID);
    expect(result.registrations.map((r) => r.id)).toEqual(["reg-me", "reg-kai"]);
  });

  it("settles the whole cart when the gateway reports it paid", async () => {
    given({ regs: cart("pending_payment"), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "paid", totalCents: 5500 }));
    settledWith({ newly_confirmed: ["reg-me", "reg-kai"] });

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);
    await runAfterCallbacks();

    expect(result.state).toBe("confirmed");
    expect(mockNotifyConfirmed).toHaveBeenCalledTimes(1);
  });

  it("reports a declined cart as failed", async () => {
    given({ regs: cart("pending_payment"), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "failed" }));

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);

    expect(result.state).toBe("failed");
  });

  it("expires a lapsed cart as a unit", async () => {
    given({ regs: cart("pending_payment", OLD), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "pending" }));
    mockRpc.mockImplementation(() =>
      Promise.resolve({ data: [{ registration_id: "reg-me" }, { registration_id: "reg-kai" }], error: null }),
    );

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);

    expect(mockRpc).toHaveBeenCalledWith(
      "expire_stale_pending_payments",
      expect.objectContaining({ p_registration_id: "reg-me" }),
    );
    expect(result.state).toBe("failed");
  });

  it("reports a cart whose registrations already expired as failed", async () => {
    given({ regs: cart("payment_expired", OLD), att: attempt() });
    mockGetPurchase.mockResolvedValue(purchase({ outcome: "pending" }));

    const result = await resolveCheckoutState(ATTEMPT_ID, USER_ID);

    expect(result.state).toBe("failed");
  });
});
