import { describe, expect, it } from "vitest";
import { refundableCents, refundState, registrationRefunds } from "../state";

describe("refundState", () => {
  it("is processing until the gateway answers", () => {
    expect(refundState({ processed_at: null, failed_at: null })).toBe("processing");
  });

  it("is failed after a failure that nothing has cleared", () => {
    expect(
      refundState({ processed_at: null, failed_at: "2026-11-10T00:00:00Z" }),
    ).toBe("failed");
  });

  it("is refunded once settled, even after an earlier failure", () => {
    expect(
      refundState({
        processed_at: "2026-11-12T00:00:00Z",
        failed_at: "2026-11-10T00:00:00Z",
      }),
    ).toBe("refunded");
  });
});

describe("registrationRefunds", () => {
  it("returns the refunds of the registration's own payment, oldest first", () => {
    const extra = { payment_id: 1, created_at: "2026-11-09T00:00:00Z" };
    const first = { payment_id: 2, created_at: "2026-11-10T00:00:00Z" };
    const second = { payment_id: 2, created_at: "2026-11-11T00:00:00Z" };
    expect(registrationRefunds([second, extra, first], 2)).toEqual([
      first,
      second,
    ]);
  });

  it("is empty when there is none", () => {
    expect(registrationRefunds([], 2)).toEqual([]);
    expect(registrationRefunds(null, 2)).toEqual([]);
  });
});

describe("refundableCents", () => {
  it("is what was paid less every refund of it", () => {
    expect(
      refundableCents({
        gross_amount_cents: 8000,
        refunds: [{ amount_cents: 3000 }, { amount_cents: 1000 }],
      }),
    ).toBe(4000);
    expect(refundableCents(null)).toBe(0);
  });
});
