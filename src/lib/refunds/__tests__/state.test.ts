import { describe, expect, it } from "vitest";
import { registrationRefund, refundState } from "../state";

describe("refundState", () => {
  it("is processing until CHIP answers", () => {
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

describe("registrationRefund", () => {
  it("returns the refund of the registration's own payment, not of an extra one", () => {
    const extra = { payment_id: 1 };
    const refund = { payment_id: 2 };
    expect(registrationRefund([extra, refund], 2)).toBe(refund);
    expect(registrationRefund([extra], 2)).toBeNull();
  });

  it("is null when there is none", () => {
    expect(registrationRefund([], 2)).toBeNull();
    expect(registrationRefund(null, 2)).toBeNull();
  });
});
