import { beforeEach, describe, expect, it, vi } from "vitest";

const { results, calls, mockFrom, mockRpc } = vi.hoisted(() => {
  const results: { data: unknown; error: unknown }[] = [];
  const calls: unknown[][] = [];
  const mockFrom = vi.fn(() => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "maybeSingle"]) {
      b[m] = vi.fn((...args: unknown[]) => {
        calls.push([m, ...args]);
        return b;
      });
    }
    b.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve(results.shift() ?? { data: null, error: null }).then(ok);
    return b;
  });
  return { results, calls, mockFrom, mockRpc: vi.fn() };
});

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: { from: mockFrom, rpc: mockRpc },
}));

import { findCheckoutAttempt, settleCheckoutAttempt } from "../settle";
import { countMetric } from "@/services/sentry/metrics";

const ATTEMPT_ID = "cccccccc-0000-4000-8000-000000000001";

beforeEach(() => {
  results.length = 0;
  calls.length = 0;
  vi.clearAllMocks();
});

describe("findCheckoutAttempt", () => {
  it("finds the attempt by the gateway's id first", async () => {
    results.push({ data: { id: ATTEMPT_ID }, error: null });

    await expect(
      findCheckoutAttempt("purchase-1", ATTEMPT_ID),
    ).resolves.toEqual({
      attempt: { id: ATTEMPT_ID },
    });
    expect(calls).toContainEqual([
      "eq",
      "gateway_transaction_id",
      "purchase-1",
    ]);
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  it("falls back to the reference, which is the attempt id", async () => {
    results.push(
      { data: null, error: null },
      { data: { id: ATTEMPT_ID }, error: null },
    );

    await expect(
      findCheckoutAttempt("purchase-1", ATTEMPT_ID),
    ).resolves.toEqual({
      attempt: { id: ATTEMPT_ID },
    });
    expect(calls).toContainEqual(["eq", "id", ATTEMPT_ID]);
  });

  it("doesn't query by a reference that isn't an id", async () => {
    results.push({ data: null, error: null });

    await expect(
      findCheckoutAttempt("purchase-1", "not-an-id"),
    ).resolves.toEqual({
      attempt: null,
    });
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  it("hands back a lookup error", async () => {
    results.push({ data: null, error: { message: "db down" } });

    await expect(findCheckoutAttempt("purchase-1", null)).resolves.toEqual({
      error: { message: "db down" },
    });
  });
});

describe("settleCheckoutAttempt", () => {
  it("settles through the RPC and fills in what the result leaves out", async () => {
    mockRpc.mockResolvedValue({
      data: { newly_confirmed: ["reg-1"] },
      error: null,
    });

    await expect(
      settleCheckoutAttempt({
        attemptId: ATTEMPT_ID,
        paid: true,
        amountCents: 5500,
        paymentMethod: "visa",
        gatewayFeeCents: 100,
      }),
    ).resolves.toEqual({
      result: {
        checkout_attempt_id: ATTEMPT_ID,
        registration_ids: [],
        already_processed: false,
        amount_mismatch: false,
        newly_confirmed: ["reg-1"],
        refund_queued: [],
        reschedule_request_id: null,
        reschedule_choice_opened: [],
        duplicate_payment: false,
        duplicate_registration_ids: [],
      },
    });
    expect(mockRpc).toHaveBeenCalledWith("settle_checkout_attempt", {
      p_checkout_attempt_id: ATTEMPT_ID,
      p_paid: true,
      p_amount_cents: 5500,
      p_payment_method: "visa",
      p_gateway_fee_cents: 100,
    });
    expect(countMetric).toHaveBeenCalledWith("checkout.settlement", {
      paid: true,
      result: "confirmed",
    });
    expect(countMetric).toHaveBeenCalledWith(
      "checkout.registrations_confirmed",
      {},
      1,
    );
  });

  it.each([
    [{ already_processed: true }, true, "already_processed"],
    [{ amount_mismatch: true }, true, "amount_mismatch"],
    [{ duplicate_payment: true }, true, "duplicate_payment"],
    [{}, false, "failed"],
  ])(
    "counts a settlement of %o (paid: %s) as %s",
    async (data, paid, result) => {
      mockRpc.mockResolvedValue({ data, error: null });

      await settleCheckoutAttempt({ attemptId: ATTEMPT_ID, paid });

      expect(countMetric).toHaveBeenCalledWith("checkout.settlement", {
        paid,
        result,
      });
      expect(countMetric).not.toHaveBeenCalledWith(
        "checkout.registrations_confirmed",
        expect.anything(),
        expect.anything(),
      );
    },
  );

  it("hands back an RPC error", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(
      settleCheckoutAttempt({ attemptId: ATTEMPT_ID, paid: false }),
    ).resolves.toEqual({
      error: { message: "boom" },
    });
    expect(countMetric).toHaveBeenCalledWith("checkout.settlement", {
      paid: false,
      result: "error",
    });
  });
});
