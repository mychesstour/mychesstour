import { beforeEach, describe, expect, it, vi } from "vitest";

const { results, calls, mockGetLimit, mockIncrease } = vi.hoisted(() => ({
  results: [] as Array<{ data: unknown; error: unknown }>,
  calls: [] as Array<[string, ...unknown[]]>,
  mockGetLimit: vi.fn(),
  mockIncrease: vi.fn(),
}));

vi.mock("@/services/supabase/admin", () => ({
  supabaseAdmin: {
    from: vi.fn(() => {
      const b: Record<string, unknown> = {};
      for (const m of [
        "select",
        "eq",
        "is",
        "update",
        "insert",
        "maybeSingle",
        "single",
      ]) {
        b[m] = vi.fn((...args: unknown[]) => {
          calls.push([m, ...args]);
          return b;
        });
      }
      b.then = (
        onfulfilled: (v: unknown) => unknown,
        onrejected?: (r: unknown) => unknown,
      ) =>
        Promise.resolve(results.shift() ?? { data: null, error: null }).then(
          onfulfilled,
          onrejected,
        );
      return b;
    }),
  },
}));

vi.mock("@/services/chip/send", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/chip/send")>();
  return {
    ...actual,
    getChipSendLimit: mockGetLimit,
    increaseChipSendLimit: mockIncrease,
  };
});

import { ChipSendError } from "@/services/chip/send";
import { requestSendBudget } from "../send-budget";

const PENDING = { id: 3, chip_send_limit_id: 77 };

function given(...rows: Array<{ data?: unknown; error?: unknown }>) {
  results.push(
    ...rows.map((r) => ({ data: r.data ?? null, error: r.error ?? null })),
  );
}

const updated = () => calls.filter(([m]) => m === "update").map(([, v]) => v);
const inserted = () => calls.filter(([m]) => m === "insert").map(([, v]) => v);
const logged = (level: "error" | "warn" | "info") =>
  vi
    .mocked(console[level])
    .mock.calls.map((c) => c.join(" "))
    .join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  results.length = 0;
  calls.length = 0;
  mockIncrease.mockResolvedValue({ id: 78 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("requestSendBudget", () => {
  it("requests budget and records the request when none is pending", async () => {
    given({ data: null }, { data: { id: 4, chip_send_limit_id: 78 } });
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "requested",
      request: { id: 4, chip_send_limit_id: 78 },
      chipSendLimitId: 78,
    });
    expect(mockIncrease).toHaveBeenCalledWith(10100);
    expect(inserted()).toEqual([
      { chip_send_limit_id: 78, amount_cents: 10100 },
    ]);
  });

  it("waits on the pending request without emailing approvers again", async () => {
    given({ data: PENDING });
    mockGetLimit.mockResolvedValue({ id: 77, status: "pending" });
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "waiting",
      request: PENDING,
    });
    expect(mockGetLimit).toHaveBeenCalledWith(77);
    expect(mockIncrease).not.toHaveBeenCalled();
    expect(logged("warn")).toContain(
      "Payout p: send limit 77 is still waiting for approval",
    );
  });

  it("records an expired request with CHIP's reason and replaces it", async () => {
    given({ data: PENDING }, {}, { data: { id: 4, chip_send_limit_id: 78 } });
    mockGetLimit.mockResolvedValue({
      id: 77,
      status: "expired",
      expiry_reason: "Superseded by a newer budget allocation request.",
    });
    const budget = await requestSendBudget(10100, "Payout p");
    expect(budget.state).toBe("requested");
    expect(updated()).toEqual([
      {
        expired_at: expect.any(String),
        expiry_reason: "Superseded by a newer budget allocation request.",
      },
      { send_budget_request_id: 4 },
    ]);
    expect(calls).toContainEqual(["eq", "send_budget_request_id", 3]);
    expect(calls).toContainEqual(["eq", "status", "pending"]);
    expect(logged("info")).toContain(
      "send limit 77 is expired (Superseded by a newer budget allocation request.); requesting a new one",
    );
  });

  it.each(["approved", "success"])(
    "records a %s request as approved and asks again when still short",
    async (status) => {
      given({ data: PENDING }, {}, { data: { id: 4, chip_send_limit_id: 78 } });
      mockGetLimit.mockResolvedValue({ id: 77, status, expiry_reason: null });
      expect((await requestSendBudget(10100, "Payout p")).state).toBe(
        "requested",
      );

      expect(updated()).toEqual([
        { approved_at: expect.any(String) },
        { send_budget_request_id: 4 },
      ]);
      expect(mockIncrease).toHaveBeenCalledWith(10100);
    },
  );

  it("assumes the pending request is live when CHIP can't be read", async () => {
    given({ data: PENDING });
    mockGetLimit.mockRejectedValue(new ChipSendError(500, "down"));
    expect((await requestSendBudget(10100, "Payout p")).state).toBe("waiting");
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it("asks nothing of CHIP when the pending request can't be read", async () => {
    given({ error: { code: "57014", message: "timeout" } });
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "unknown",
    });
    expect(mockIncrease).not.toHaveBeenCalled();
  });

  it("reports unknown when CHIP refuses the request", async () => {
    given({ data: null });
    mockIncrease.mockRejectedValue(
      new ChipSendError(400, "no convertible balance"),
    );
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "unknown",
    });
    expect(inserted()).toEqual([]);
  });

  it("waits on the request another run recorded first", async () => {
    given(
      { data: null },
      {
        error: {
          code: "23505",
          message: "uq_send_budget_requests_one_pending",
        },
      },
      { data: { id: 5, chip_send_limit_id: 79 } },
    );
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "waiting",
      request: { id: 5, chip_send_limit_id: 79 },
    });
    expect(logged("error")).toContain("failed to persist send limit 78");
  });

  it("still reports the CHIP request when it can't be recorded", async () => {
    given({ data: null }, { error: { code: "XX000", message: "boom" } });
    expect(await requestSendBudget(10100, "Payout p")).toEqual({
      state: "requested",
      request: null,
      chipSendLimitId: 78,
    });
  });
});
