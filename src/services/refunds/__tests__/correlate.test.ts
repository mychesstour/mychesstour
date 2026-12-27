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

function refund(
  id: number,
  overrides: Record<string, unknown> = {},
  grossCents = 2100,
) {
  return {
    id,
    chip_refund_id: null,
    processed_at: null,
    last_fired_at: null,
    created_at: "2026-12-01T00:00:00Z",
    payment: { gross_amount_cents: grossCents },
    ...overrides,
  };
}

beforeEach(() => {
  mockFrom.mockClear();
  for (const key of Object.keys(tables)) delete tables[key];
  tables.checkout_attempts = { data: { id: "attempt-1" }, error: null };
  tables.payments = {
    data: [{ id: 11 }, { id: 12 }],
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
        refund(1, {
          processed_at: "2026-12-02T00:00:00Z",
          chip_refund_id: "chip-r-1",
        }),
        refund(2),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-1", 2100)).resolves.toEqual(
      { refundId: 1 },
    );
  });

  it("looks only at refunds of the purchase's own lines, so a second payment's refund isn't taken for the first's (#1006)", async () => {
    tables.refunds = { data: [refund(1)], error: null };

    await findRefundForPurchase("p", null, 2100);

    const call = mockFrom.mock.calls.findIndex(([table]) => table === "refunds");
    const builder = mockFrom.mock.results[call].value as { in: ReturnType<typeof vi.fn> };
    expect(builder.in).toHaveBeenCalledWith("payment_id", [11, 12]);
  });

  it("picks the open refund for the amount CHIP refunded", async () => {
    tables.refunds = {
      data: [refund(1, {}, 5300), refund(2, {}, 2100)],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-2", 2100)).resolves.toEqual(
      { refundId: 2 },
    );
  });

  it("prefers the most recently fired open refund", async () => {
    tables.refunds = {
      data: [
        refund(1, { last_fired_at: "2026-12-02T00:00:00Z" }),
        refund(2, { last_fired_at: "2026-12-03T00:00:00Z" }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", null, null)).resolves.toEqual({
      refundId: 2,
    });
  });

  it("falls back to the only refund on a single-player purchase", async () => {
    tables.payments = { data: [{ id: 11 }], error: null };
    tables.refunds = {
      data: [
        refund(1, {
          processed_at: "2026-12-02T00:00:00Z",
        }),
      ],
      error: null,
    };

    await expect(findRefundForPurchase("p", "chip-r-9", null)).resolves.toEqual(
      { refundId: 1 },
    );
  });

  it("doesn't take a second CHIP refund for the only refund, settled by another one", async () => {
    tables.payments = { data: [{ id: 11 }], error: null };
    tables.refunds = {
      data: [
        refund(1, {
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
        refund(1, {
          processed_at: "2026-12-02T00:00:00Z",
        }),
        refund(2, {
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
