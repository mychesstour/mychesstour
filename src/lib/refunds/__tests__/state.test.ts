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
  it("returns the registration's refund", () => {
    const refund = { id: "b" };
    expect(registrationRefund([refund])).toBe(refund);
  });

  it("is null when there is none", () => {
    expect(registrationRefund([])).toBeNull();
    expect(registrationRefund(null)).toBeNull();
  });
});
