import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockChargedBack, rows } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockChargedBack: vi.fn(),
  rows: {
    value: { data: null, error: null } as { data: unknown; error: unknown },
  },
}));

vi.mock("@/services/supabase/admin", () => {
  const builder: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(rows.value).then(resolve),
  };
  for (const m of ["select", "eq", "order"]) builder[m] = () => builder;
  return { supabaseAdmin: { from: () => builder, rpc: mockRpc } };
});
vi.mock("@/services/registrations/charged-back", () => ({
  loadChargedBackIds: mockChargedBack,
}));

import { loadRefundablePlayers, refundPartOfFee } from "../part-of-fee";

const PARAMS = {
  adminId: "admin",
  tournamentId: "t1",
  registrationIds: ["r1", "r2"],
  amountCents: 3000,
  note: "Fee set too high",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockChargedBack.mockResolvedValue({ ids: new Set(), error: null });
});

describe("loadRefundablePlayers", () => {
  const row = (
    id: string,
    refunds: [amount: number, processedAt: string | null][] = [],
    gross = 8000,
  ) => ({
    id,
    player: { first_name: "Aina", last_name: "Tan" },
    payment: {
      gross_amount_cents: gross,
      refunds: refunds.map(([amount_cents, processed_at]) => ({
        amount_cents,
        checkout_refund: { processed_at },
      })),
    },
  });

  it("lists who has something left to refund, and how much", async () => {
    rows.value = {
      data: [
        row("full"),
        row("part", [[3000, "2026-12-30T00:00:00Z"]]),
        row("waiting", [[3000, null]]),
        row("refunded", [[8000, "2026-12-30T00:00:00Z"]]),
        row("free", [], 0),
        row("disputed"),
        { id: "unpaid", player: null, payment: null },
      ],
      error: null,
    };
    mockChargedBack.mockResolvedValue({
      ids: new Set(["disputed"]),
      error: null,
    });

    const player = {
      name: "Aina Tan",
      gross_amount_cents: 8000,
      refund_waiting: false,
    };
    expect(await loadRefundablePlayers("t1")).toEqual({
      data: [
        { ...player, registration_id: "full", refundable_cents: 8000 },
        { ...player, registration_id: "part", refundable_cents: 5000 },
        {
          ...player,
          registration_id: "waiting",
          refundable_cents: 5000,
          refund_waiting: true,
        },
      ],
    });
  });

  it.each(["registrations", "chargebacks"])(
    "passes on an error loading the %s",
    async (what) => {
      const error = { message: "db down" };
      rows.value = { data: [], error: what === "registrations" ? error : null };
      mockChargedBack.mockResolvedValue({
        ids: new Set(),
        error: what === "chargebacks" ? error : null,
      });
      expect(await loadRefundablePlayers("t1")).toEqual({ error });
    },
  );
});

describe("refundPartOfFee", () => {
  it("queues the refunds", async () => {
    mockRpc.mockResolvedValue({
      data: { tournament_id: "t1", refunds: 2, total_cents: 6000 },
      error: null,
    });
    expect(await refundPartOfFee(PARAMS)).toEqual({
      ok: true,
      refunds: 2,
      totalCents: 6000,
    });
    expect(mockRpc).toHaveBeenCalledWith("refund_part_of_fee", {
      p_admin_id: "admin",
      p_tournament_id: "t1",
      p_registration_ids: ["r1", "r2"],
      p_amount_cents: 3000,
      p_note: "Fee set too high",
    });
  });

  it.each([
    ["REFUND_ALREADY_QUEUED", /already has a refund on its way/],
    ["REFUND_NOT_ALLOWED: tournament_not_published", /Only a published/],
    ["REFUND_NOT_ALLOWED: player_not_paid", /no longer has a paid entry/],
    ["REFUND_NOT_ALLOWED: charged_back", /bank already returned/],
    ["REFUND_EXCEEDS_PAYMENT: 2500", /only has RM 25\.00 left/],
    [
      "REFUND_BLOCKED_BY_PAYOUT: sending",
      /payout to the organizer is being sent/,
    ],
    ["REFUND_BLOCKED_BY_PAYOUT: 5580", /must pay back RM 55\.80/],
  ])("explains %s", async (message, expected) => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message },
    });
    expect(await refundPartOfFee(PARAMS)).toEqual({
      ok: false,
      kind: "refused",
      code: message.split(":")[0],
      message: expect.stringMatching(expected),
    });
  });

  it.each([
    ["not_found", { code: "P0002", message: "tournament t1 not found" }],
    ["forbidden", { code: "42501", message: "REFUND_FORBIDDEN: no" }],
  ])("reports %s", async (kind, error) => {
    mockRpc.mockResolvedValue({ data: null, error });
    expect(await refundPartOfFee(PARAMS)).toEqual({ ok: false, kind });
  });

  it("passes anything else on", async () => {
    const error = { code: "XX000", message: "boom" };
    mockRpc.mockResolvedValue({ data: null, error });
    expect(await refundPartOfFee(PARAMS)).toEqual({
      ok: false,
      kind: "error",
      error,
    });
  });
});
