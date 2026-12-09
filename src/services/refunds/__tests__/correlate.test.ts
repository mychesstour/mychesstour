import { beforeEach, describe, expect, it, vi } from "vitest";

const { tables, mockFrom } = vi.hoisted(() => {
  const tables: Record<string, { data: unknown; error: unknown }> = {};
  const mockFrom = vi.fn((table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "neq", "maybeSingle"]) {
      b[m] = vi.fn(() => b);
    }
    b.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve(tables[table] ?? { data: null, error: null }).then(ok);
    return b;
  });
  return { tables, mockFrom };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom },
}));

import { findRefundForPurchase } from "../correlate";

function refund(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    status: "pending",
    chip_refund_id: null,
    refund_amount_cents: 2100,
    processed_at: null,
    last_fired_at: null,
    requested_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key];
  tables.checkout_attempts = { data: { id: "attempt-1" }, error: null };
  tables.payments = {
    data: [{ registration_id: "reg-me" }, { registration_id: "reg-kai" }],
    error: null,
  };
});

describe("findRefundForPurchase", () => {
  it("finds nothing for a purchase that isn't a checkout", async () => {
    tables.checkout_attempts = { data: null, error: null };

    await expect(findRefundForPurchase("p", "r", 100)).resolves.toEqual({
      refundId: null,
    });
  });

  it("matches the refund CHIP already told us about, so a redelivery is a no-op", async () => {
    tables.refunds = {
      data: [
        refund("rf-me", {
          status: "approved",
          processed_at: "2026-12-02T00:00:00Z",
          chip_refund_id: "chip-r-1",
        }),
        refund("rf-kai"),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-1", 2100)).resolves.toEqual(
      { refundId: "rf-me" },
    );
  });

  it("picks the open refund for the amount CHIP refunded", async () => {
    tables.refunds = {
      data: [
        refund("rf-me", { refund_amount_cents: 5300 }),
        refund("rf-kai", { refund_amount_cents: 2100 }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-2", 2100)).resolves.toEqual(
      { refundId: "rf-kai" },
    );
  });

  it("prefers the most recently fired open refund", async () => {
    tables.refunds = {
      data: [
        refund("rf-me", { last_fired_at: "2026-12-02T00:00:00Z" }),
        refund("rf-kai", { last_fired_at: "2026-12-03T00:00:00Z" }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", null, null)).resolves.toEqual({
      refundId: "rf-kai",
    });
  });

  it("falls back to the only refund on a single-player purchase", async () => {
    tables.payments = { data: [{ registration_id: "reg-me" }], error: null };
    tables.refunds = {
      data: [
        refund("rf-me", {
          status: "approved",
          processed_at: "2026-12-02T00:00:00Z",
        }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-9", null)).resolves.toEqual(
      { refundId: "rf-me" },
    );
  });

  it("doesn't take a second CHIP refund for the only refund, settled by another one", async () => {
    tables.payments = { data: [{ registration_id: "reg-me" }], error: null };
    tables.refunds = {
      data: [
        refund("rf-me", {
          status: "approved",
          chip_refund_id: "chip-r-1",
          processed_at: "2026-12-02T00:00:00Z",
        }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-9", null)).resolves.toEqual(
      { refundId: null },
    );
  });

  it("won't guess between settled refunds on a shared purchase", async () => {
    tables.refunds = {
      data: [
        refund("rf-me", {
          status: "approved",
          processed_at: "2026-12-02T00:00:00Z",
        }),
        refund("rf-kai", {
          status: "approved",
          processed_at: "2026-12-02T00:00:00Z",
        }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-9", null)).resolves.toEqual(
      { refundId: null },
    );
  });

  it("hands back a lookup error so the webhook can ask CHIP to redeliver", async () => {
    tables.refunds = { data: null, error: { message: "db down" } };

    await expect(findRefundForPurchase("p", null, null)).resolves.toEqual({
      error: { message: "db down" },
    });
  });
});
