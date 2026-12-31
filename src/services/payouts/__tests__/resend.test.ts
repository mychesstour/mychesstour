import { describe, expect, it } from "vitest";
import { canResend } from "../resend";

const base = {
  status: "pending",
  processed_at: null,
  gateway_payout_id: null,
};

describe("canResend", () => {
  it("offers a re-send of an approved payout that hasn't gone out", () => {
    expect(canResend(base)).toBe(true);
  });

  it("offers one for a claimed send that never recorded an instruction", () => {
    expect(canResend({ ...base, status: "processing" })).toBe(true);
  });

  it.each([
    ["out with the gateway", { status: "processing", gateway_payout_id: 8 }],
    ["paid", { status: "paid", processed_at: "2026-11-01T00:00:00Z" }],
    ["failed", { status: "failed", processed_at: "2026-11-01T00:00:00Z" }],
  ])("offers nothing for a payout that is %s", (_label, overrides) => {
    expect(canResend({ ...base, ...overrides })).toBe(false);
  });
});
